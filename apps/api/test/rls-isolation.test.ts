import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma, withUser, createUser, deleteUser, dbReachable } from './helpers/db.js';

/**
 * Proves tenant isolation at the DATABASE layer (LLD §13), not just in app code:
 * the app connects as a non-owner role with FORCE ROW LEVEL SECURITY, so even a
 * query that "forgets" to filter by user_id can only see the current user's rows.
 *
 * Needs a running Postgres with the schema applied (docker compose up db, then
 * npm run migrate && npm run db:setup). Skipped automatically when unreachable.
 */
const maybe = (await dbReachable()) ? describe : describe.skip;

maybe('RLS tenant isolation', () => {
  let userA = '';
  let userB = '';
  let docA = '';

  beforeAll(async () => {
    userA = await createUser(`a_${Date.now()}@test.local`);
    userB = await createUser(`b_${Date.now()}@test.local`);

    // User A owns a chat with a document in it.
    docA = await withUser(userA, async (tx) => {
      const convo = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO conversations (user_id) VALUES (${userA}::uuid) RETURNING id
      `;
      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO documents (user_id, conversation_id, name, name_key)
        VALUES (${userA}::uuid, ${convo[0]!.id}::uuid, 'secret.pdf', 'secret')
        RETURNING id
      `;
      return rows[0]!.id;
    });
  });

  afterAll(async () => {
    await deleteUser(userA).catch(() => {});
    await deleteUser(userB).catch(() => {});
    await prisma.$disconnect();
  });

  it("A sees their own document", async () => {
    const docs = await withUser(userA, (tx) => tx.document.findMany());
    expect(docs.map((d) => d.id)).toContain(docA);
  });

  it("B cannot list A's document via the ORM", async () => {
    const docs = await withUser(userB, (tx) => tx.document.findMany());
    expect(docs.map((d) => d.id)).not.toContain(docA);
  });

  it("B cannot fetch A's document by id, even knowing the id", async () => {
    const doc = await withUser(userB, (tx) =>
      tx.document.findUnique({ where: { id: docA } }),
    );
    expect(doc).toBeNull();
  });

  it("a raw unfiltered SELECT in B's context returns zero of A's rows (RLS, not app filter)", async () => {
    const rows = await withUser(userB, (tx) =>
      // deliberately NO user_id filter — RLS must still hide A's row
      tx.$queryRaw<{ id: string }[]>`SELECT id FROM documents`,
    );
    expect(rows.map((r) => r.id)).not.toContain(docA);
  });

  it("B cannot delete A's document", async () => {
    await withUser(userB, (tx) => tx.$executeRaw`DELETE FROM documents WHERE id = ${docA}::uuid`);
    const stillThere = await withUser(userA, (tx) =>
      tx.document.findUnique({ where: { id: docA } }),
    );
    expect(stillThere?.id).toBe(docA);
  });

  it("a query with no app.user_id set sees nothing", async () => {
    // Bare prisma call: no withUser, so app.user_id is unset -> app_user_id() is NULL.
    const rows = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM documents`;
    expect(rows).toHaveLength(0);
  });
});
