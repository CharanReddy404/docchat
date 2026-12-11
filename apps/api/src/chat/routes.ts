import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { sendMessageInput, type ChatSSEEvent, type SourceRef } from '@docchat/shared';
import { requireAuth, userId } from '../auth/middleware.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { RateLimitedError } from '../llm/retry.js';
import * as convo from './conversations.js';
import * as chat from './service.js';

const idParam = z.string().uuid();

const chatLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.userId ?? req.ip ?? 'anon',
  message: { error: { code: 'rate_limited', message: 'Too many questions. Slow down a moment.' } },
});

export const chatRouter = Router();
chatRouter.use(requireAuth);

chatRouter.get('/conversations', async (req, res) => {
  res.json({ conversations: await convo.listConversations(userId(req)) });
});

chatRouter.post('/conversations', async (req, res) => {
  res.status(201).json(await convo.createConversation(userId(req)));
});

chatRouter.get('/conversations/:id', async (req, res) => {
  res.json(await convo.getConversation(userId(req), idParam.parse(req.params.id)));
});

chatRouter.patch('/conversations/:id', async (req, res) => {
  const { title } = z.object({ title: z.string().trim().min(1).max(120) }).parse(req.body);
  await convo.renameConversation(userId(req), idParam.parse(req.params.id), title);
  res.sendStatus(204);
});

chatRouter.delete('/conversations/:id', async (req, res) => {
  await convo.deleteConversation(userId(req), idParam.parse(req.params.id));
  res.sendStatus(204);
});

// --- the chat SSE endpoint ---
chatRouter.post('/conversations/:id/messages', chatLimiter, async (req, res) => {
  const uid = userId(req);
  const conversationId = idParam.parse(req.params.id);
  const input = sendMessageInput.parse(req.body);

  // Preflight BEFORE opening the stream, so 404 / budget errors are clean JSON.
  const pre = await chat.preflight(uid, conversationId, input);

  // Open the SSE stream.
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event: ChatSSEEvent) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    await chat.runAnswer(
      uid,
      conversationId,
      input,
      pre,
      {
        meta: (userMessageId, assistantMessageId, sources: SourceRef[]) =>
          send({ type: 'meta', userMessageId, assistantMessageId, sources }),
        delta: (text) => send({ type: 'delta', text }),
        final: (status, content, citations) => send({ type: 'final', status, content, citations }),
      },
      controller.signal,
    );
  } catch (err) {
    if (!controller.signal.aborted) {
      const code = err instanceof RateLimitedError ? 'rate_limited' : 'llm_unavailable';
      const message =
        err instanceof AppError || err instanceof RateLimitedError
          ? err.message
          : 'The AI service is unavailable right now.';
      logger.error({ err: String(err), conversationId }, 'chat stream failed');
      send({ type: 'error', code, message });
    }
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
});
