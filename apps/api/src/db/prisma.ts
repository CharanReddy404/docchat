import { PrismaClient, Prisma } from '../generated/prisma/index.js';

/**
 * Prisma client, connected as the non-owner app role (DATABASE_URL). RLS is
 * FORCEd on that role, so a bare query with no `app.user_id` set sees zero rows.
 * Every request- or worker-scoped DB access therefore goes through `withUser`.
 */
export const prisma = new PrismaClient({
  log: process.env.PRISMA_LOG === '1' ? ['query', 'warn', 'error'] : ['warn', 'error'],
});

/** A Prisma client bound to a single transaction/connection. */
export type Tx = Prisma.TransactionClient;

/**
 * Run `fn` inside an interactive transaction whose connection has the caller's
 * identity set, so RLS scopes every query to this user (LLD §4.2).
 *
 * `set_config(..., true)` is transaction-LOCAL: the setting is dropped at COMMIT/
 * ROLLBACK, so a pooled connection never leaks one user's identity to the next.
 *
 * IMPORTANT: never do slow network I/O (LLM calls) inside here — it pins a
 * pooled connection and can blow the transaction timeout. Read what you need,
 * return, call the model outside, then persist in a second `withUser`.
 */
export function withUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
}

export { Prisma };
