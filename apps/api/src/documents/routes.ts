import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { resolveInput } from '@docchat/shared';
import { config } from '../config.js';
import { requireAuth, userId } from '../auth/middleware.js';
import { notifyNewJob } from '../ingestion/worker.js';
import { validateUpload } from './upload.js';
import * as docs from './service.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
});

const idParam = z.string().uuid();

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

// --- Documents live inside a conversation (one chat, its own documents) ---

documentsRouter.get('/conversations/:cid/documents', async (req, res) => {
  const cid = idParam.parse(req.params.cid);
  res.json({ documents: await docs.listDocuments(userId(req), cid) });
});

documentsRouter.post('/conversations/:cid/documents/resolve', async (req, res) => {
  const cid = idParam.parse(req.params.cid);
  const { filename } = resolveInput.parse(req.body);
  res.json(await docs.resolveDocument(userId(req), cid, filename));
});

documentsRouter.post('/conversations/:cid/documents', upload.single('file'), async (req, res) => {
  const cid = idParam.parse(req.params.cid);
  const file = await validateUpload(req.file);
  const created = await docs.createDocument(userId(req), cid, file);
  notifyNewJob();
  res.status(202).json(created);
});

documentsRouter.post(
  '/conversations/:cid/documents/:id/versions',
  upload.single('file'),
  async (req, res) => {
    idParam.parse(req.params.cid);
    const id = idParam.parse(req.params.id);
    const file = await validateUpload(req.file);
    const created = await docs.addVersion(userId(req), id, file);
    notifyNewJob();
    res.status(202).json(created);
  },
);

documentsRouter.delete('/conversations/:cid/documents/:id', async (req, res) => {
  idParam.parse(req.params.cid);
  const id = idParam.parse(req.params.id);
  await docs.deleteDocument(userId(req), id);
  res.sendStatus(204);
});

// --- Read a single document, or a page's text for the in-chat source panel ---

documentsRouter.get('/documents/:id', async (req, res) => {
  const id = idParam.parse(req.params.id);
  res.json(await docs.getDocument(userId(req), id));
});

documentsRouter.get('/documents/:id/pages/:pageNo', async (req, res) => {
  const id = idParam.parse(req.params.id);
  const pageNo = z.coerce.number().int().positive().parse(req.params.pageNo);
  res.json(await docs.getPage(userId(req), id, pageNo));
});
