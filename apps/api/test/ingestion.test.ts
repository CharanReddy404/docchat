import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/http/app.js';
import { processNextJob } from '../src/ingestion/worker.js';
import { prisma, withUser, dbReachable } from './helpers/db.js';

const maybe = (await dbReachable()) ? describe : describe.skip;

/** Drain every queued job (serial, like the worker). */
async function drainJobs(): Promise<void> {
  // eslint-disable-next-line no-empty
  while (await processNextJob()) {}
}

maybe('ingestion end-to-end', () => {
  const app = createApp();
  const agent = request.agent(app);
  const email = `ingest_${Date.now()}@test.local`;
  const password = 'correct horse battery staple';
  let conversationId = '';
  let documentId = '';

  afterAll(async () => {
    await agent.delete('/api/me').send({ password }).catch(() => {});
    await prisma.$disconnect();
  });

  it('signs up and starts a chat', async () => {
    const res = await agent.post('/api/auth/signup').send({ email, password });
    expect(res.status).toBe(201);
    const conv = await agent.post('/api/conversations');
    expect(conv.status).toBe(201);
    conversationId = conv.body.id;
  });

  it('uploads a TXT and ingests it to ready with chunks', async () => {
    const content =
      '# Leave Policy\n\nEmployees receive 20 days of paid leave per year.\n\n' +
      '# Notice Period\n\nThe notice period is 60 days for all full-time staff.\n';
    const up = await agent
      .post(`/api/conversations/${conversationId}/documents`)
      .attach('file', Buffer.from(content), 'policy.txt');
    expect(up.status).toBe(202);
    documentId = up.body.documentId;

    await drainJobs();

    const doc = await agent.get(`/api/documents/${documentId}`);
    expect(doc.status).toBe(200);
    expect(doc.body.status).toBe('ready');
    expect(doc.body.pageCount).toBeGreaterThanOrEqual(1);
    expect(doc.body.summary).toBeTruthy();

    // Chunks were stored and embedded, scoped to this user's active version.
    const chunks = await chunkCount(email, documentId);
    expect(chunks).toBeGreaterThan(0);
  });

  it('a second version replaces the first (no old chunks remain)', async () => {
    const v2 = '# Leave Policy\n\nEmployees now receive 25 days of paid leave per year.\n';
    const up = await agent
      .post(`/api/conversations/${conversationId}/documents/${documentId}/versions`)
      .attach('file', Buffer.from(v2), 'policy.txt');
    expect(up.status).toBe(202);

    await drainJobs();

    const doc = await agent.get(`/api/documents/${documentId}`);
    expect(doc.body.status).toBe('ready');
    expect(doc.body.versionNo).toBe(2);

    // Only the active (v2) version has chunks; v1's chunks are gone.
    const uid = await userIdOf(email);
    const byVersion = await withUser(uid, (tx) =>
      tx.$queryRaw<{ version_no: number; n: bigint }[]>`
        SELECT v.version_no, count(c.*) AS n
          FROM document_versions v
          LEFT JOIN chunks c ON c.version_id = v.id
         WHERE v.document_id = ${documentId}::uuid
         GROUP BY v.version_no ORDER BY v.version_no
      `,
    );
    const v1 = byVersion.find((r) => r.version_no === 1);
    const v2row = byVersion.find((r) => r.version_no === 2);
    expect(Number(v1?.n ?? 0)).toBe(0);
    expect(Number(v2row?.n ?? 0)).toBeGreaterThan(0);
  });

  it('rejects an unsupported file type cleanly', async () => {
    // A real PNG (sniffed by magic bytes) is not an allowed document type.
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(64),
    ]);
    const res = await agent
      .post(`/api/conversations/${conversationId}/documents`)
      .attach('file', png, 'x.png');
    expect(res.status).toBe(415);
  });

  it('deletes the document (chunks gone)', async () => {
    const del = await agent.delete(`/api/conversations/${conversationId}/documents/${documentId}`);
    expect(del.status).toBe(204);
    const uid = await userIdOf(email);
    const remaining = await withUser(uid, (tx) =>
      tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM chunks WHERE document_id = ${documentId}::uuid`,
    );
    expect(Number(remaining[0]!.n)).toBe(0);
  });
});

async function userIdOf(email: string): Promise<string> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM auth_find_user(${email}::citext)
  `;
  return rows[0]!.id;
}

async function chunkCount(email: string, documentId: string): Promise<number> {
  const uid = await userIdOf(email);
  const rows = await withUser(uid, (tx) =>
    tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM chunks WHERE document_id = ${documentId}::uuid`,
  );
  return Number(rows[0]!.n);
}
