import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/http/app.js';
import { processNextJob } from '../src/ingestion/worker.js';
import { prisma, dbReachable } from './helpers/db.js';
import type { ChatSSEEvent } from '@docchat/shared';

const maybe = (await dbReachable()) ? describe : describe.skip;

async function drainJobs(): Promise<void> {
  // eslint-disable-next-line no-empty
  while (await processNextJob()) {}
}

/** Parse an SSE response body into typed events. */
function parseSse(body: string): ChatSSEEvent[] {
  const events: ChatSSEEvent[] = [];
  for (const block of body.split('\n\n')) {
    const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
    if (dataLine) events.push(JSON.parse(dataLine.slice(5).trim()));
  }
  return events;
}

async function ask(
  agent: ReturnType<typeof request.agent>,
  conversationId: string,
  text: string,
): Promise<ChatSSEEvent[]> {
  const res = await agent.post(`/api/conversations/${conversationId}/messages`).send({ text });
  return parseSse(res.text);
}

maybe('chat (retrieval + grounded answer)', () => {
  const app = createApp();
  const agentA = request.agent(app);
  const agentB = request.agent(app);
  const emailA = `chatA_${Date.now()}@test.local`;
  const emailB = `chatB_${Date.now()}@test.local`;
  const password = 'correct horse battery staple';
  let conversationId = '';

  afterAll(async () => {
    await agentA.delete('/api/me').send({ password }).catch(() => {});
    await agentB.delete('/api/me').send({ password }).catch(() => {});
    await prisma.$disconnect();
  });

  it('sets up a chat with a document', async () => {
    await agentA.post('/api/auth/signup').send({ email: emailA, password });
    const conv = await agentA.post('/api/conversations');
    conversationId = conv.body.id;
    const content =
      '# Notice Period\n\nThe notice period is 60 days for all full-time staff.\n\n' +
      '# Leave\n\nEmployees receive 20 days of paid leave per year.\n';
    await agentA
      .post(`/api/conversations/${conversationId}/documents`)
      .attach('file', Buffer.from(content), 'policy.txt');
    await drainJobs();
  });

  it('answers a grounded question with a citation and persists it', async () => {
    const events = await ask(agentA, conversationId, 'What is the notice period?');
    const meta = events.find((e) => e.type === 'meta');
    const final = events.find((e) => e.type === 'final');
    const deltas = events.filter((e) => e.type === 'delta');

    expect(meta && meta.type === 'meta' && meta.sources.length).toBeGreaterThan(0);
    expect(deltas.length).toBeGreaterThan(0);
    expect(final && final.type === 'final' && final.status).toBe('answered');
    expect(final && final.type === 'final' && final.citations.length).toBeGreaterThan(0);
    expect(final && final.type === 'final' && final.content).toContain('[S1]');

    // Persisted with its sources.
    const convo = await agentA.get(`/api/conversations/${conversationId}`);
    const assistant = convo.body.messages.find(
      (m: { role: string }) => m.role === 'assistant',
    );
    expect(assistant.status).toBe('answered');
    expect(assistant.sources.length).toBeGreaterThan(0);
  });

  it('refuses (not_found) when the documents do not cover the question', async () => {
    const events = await ask(agentA, conversationId, 'xyzzy plugh frobnicate quuxbar?');
    const final = events.find((e) => e.type === 'final');
    expect(final && final.type === 'final' && final.status).toBe('not_found');
    expect(final && final.type === 'final' && final.citations.length).toBe(0);
  });

  it('scopes documents to their chat: a new chat sees none of them', async () => {
    // Same user, different conversation with no document of its own.
    const conv2 = await agentA.post('/api/conversations');
    const events = await ask(agentA, conv2.body.id, 'What is the notice period?');
    const meta = events.find((e) => e.type === 'meta');
    const final = events.find((e) => e.type === 'final');
    expect(meta && meta.type === 'meta' && meta.sources.length).toBe(0);
    expect(final && final.type === 'final' && final.status).toBe('not_found');
  });

  it("never retrieves another user's documents (RLS)", async () => {
    await agentB.post('/api/auth/signup').send({ email: emailB, password });
    const conv = await agentB.post('/api/conversations');
    // B asks about A's content; B has no documents, so it must be not_found.
    const events = await ask(agentB, conv.body.id, 'What is the notice period?');
    const meta = events.find((e) => e.type === 'meta');
    const final = events.find((e) => e.type === 'final');
    expect(meta && meta.type === 'meta' && meta.sources.length).toBe(0);
    expect(final && final.type === 'final' && final.status).toBe('not_found');
  });
});
