import { Router } from 'express';
import { prisma } from '../../db/prisma.js';

export const healthRouter = Router();

// Liveness + DB check. Does not touch any tenant table, so no RLS context needed.
healthRouter.get('/healthz', async (_req, res) => {
  let db = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    db = false;
  }
  res.status(db ? 200 : 503).json({ ok: db, db });
});
