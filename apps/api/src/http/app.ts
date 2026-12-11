import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { ZodError } from 'zod';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../db/prisma.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from '../auth/routes.js';
import { documentsRouter } from '../documents/routes.js';
import { chatRouter } from '../chat/routes.js';

/** Builds the Express app. Routers are mounted here; boot lives in index.ts. */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  // One proxy hop in front (Next.js rewrite / Render) — needed for correct
  // client IPs in rate limiting and Secure cookies.
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // CORS is only needed when the web app calls the API cross-origin in dev.
  // In prod the Next.js rewrite keeps everything same-origin (no CORS at all).
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origin === config.WEB_ORIGIN) {
      res.header('Access-Control-Allow-Origin', origin);
      res.header('Access-Control-Allow-Credentials', 'true');
      res.header('Access-Control-Allow-Headers', 'Content-Type');
      res.header('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      if (req.method === 'OPTIONS') {
        res.sendStatus(204);
        return;
      }
    }
    next();
  });

  app.use('/api', healthRouter);
  app.use('/api', authRouter);
  app.use('/api', documentsRouter);
  app.use('/api', chatRouter);

  // 404 for unknown API routes.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Not found' } });
  });

  // Central error handler: maps AppError / ZodError to clean JSON; hides details
  // of unexpected errors. Never leaks document content (nothing is logged here
  // but the error message).
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err instanceof multer.MulterError) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? `File is too large. The limit is ${config.MAX_UPLOAD_MB} MB.`
          : 'Upload rejected.';
      res.status(413).json({ error: { code: 'payload_too_large', message: msg } });
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'invalid_input',
          message: err.issues[0]?.message ?? 'Invalid input',
        },
      });
      return;
    }
    logger.error({ err, path: req.path, method: req.method }, 'unhandled error');
    res.status(500).json({ error: { code: 'internal', message: 'Something went wrong' } });
  });

  return app;
}

/** Liveness check used by boot and tests. */
export async function dbOk(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}
