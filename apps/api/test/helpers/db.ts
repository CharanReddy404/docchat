import { prisma, withUser } from '../../src/db/prisma.js';

export { prisma, withUser };

/** True when a Postgres with the schema is reachable; integration tests skip otherwise. */
export async function dbReachable(): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

/** Create a user via the SECURITY DEFINER function (as the app would at signup). */
export async function createUser(email: string): Promise<string> {
  const rows = await prisma.$queryRaw<{ auth_create_user: string }[]>`
    SELECT auth_create_user(${email}::citext, ${'x'}) AS auth_create_user
  `;
  return rows[0]!.auth_create_user;
}

/** Remove a user and everything they own (cascades), as that user (RLS allows self). */
export async function deleteUser(userId: string): Promise<void> {
  await withUser(userId, (tx) => tx.$executeRaw`DELETE FROM users WHERE id = ${userId}::uuid`);
}
