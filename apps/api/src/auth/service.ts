import type { MeDTO, UserDTO } from '@docchat/shared';
import { prisma, withUser, Prisma } from '../db/prisma.js';
import { config } from '../config.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { hashPassword, verifyPassword, verifyAgainstDummy } from './password.js';
import { badRequest } from '../lib/errors.js';

function toUserDTO(u: { id: string; email: string; createdAt: Date }): UserDTO {
  return { id: u.id, email: u.email, createdAt: u.createdAt.toISOString() };
}

/** True when a raw-query error is a unique-violation (duplicate email). */
function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P2002 (ORM) or P2010 (raw) carrying Postgres code 23505.
    const meta = err.meta as { code?: string } | undefined;
    return err.code === 'P2002' || meta?.code === '23505';
  }
  return err instanceof Error && /duplicate key|23505/.test(err.message);
}

/**
 * Create a user. Uses the SECURITY DEFINER auth_create_user() because signup
 * happens before any identity exists, so RLS would otherwise block the insert.
 */
export async function signup(email: string, password: string): Promise<UserDTO> {
  const passwordHash = await hashPassword(password);
  let id: string;
  try {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT auth_create_user(${email}::citext, ${passwordHash}) AS id
    `;
    id = rows[0]!.id;
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw conflict('email_taken', 'An account with this email already exists.');
    }
    throw err;
  }
  // Read the row back as the new user (RLS permits reading your own row).
  const user = await withUser(id, (tx) => tx.user.findUniqueOrThrow({ where: { id } }));
  return toUserDTO(user);
}

/**
 * Verify credentials. Uses auth_find_user() (pre-identity lookup). Always runs a
 * password verification — a dummy one when the email is unknown — so timing can't
 * distinguish the two cases.
 */
export async function login(email: string, password: string): Promise<UserDTO> {
  const rows = await prisma.$queryRaw<{ id: string; password_hash: string }[]>`
    SELECT id, password_hash FROM auth_find_user(${email}::citext)
  `;
  const found = rows[0];
  if (!found) {
    await verifyAgainstDummy(password);
    throw unauthorized('Invalid email or password.');
  }
  const ok = await verifyPassword(found.password_hash, password);
  if (!ok) throw unauthorized('Invalid email or password.');

  const user = await withUser(found.id, (tx) =>
    tx.user.findUniqueOrThrow({ where: { id: found.id } }),
  );
  return toUserDTO(user);
}

function utcDayStart(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

const PROVIDER_NOTE: Record<'gemini' | 'ollama', string> = {
  gemini:
    'Using the Gemini free tier — Google may use submitted content to improve its products. Use local (Ollama) mode for private documents.',
  ollama: 'Using local Ollama — your documents never leave this machine.',
};

/** Current user plus today's usage counters and the active provider note. */
export async function getMe(id: string): Promise<MeDTO> {
  return withUser(id, async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id } });
    const usage = await tx.usageDaily.findUnique({
      where: { userId_day: { userId: id, day: utcDayStart() } },
    });
    return {
      user: toUserDTO(user),
      usage: {
        chatsToday: usage?.chats ?? 0,
        chatLimit: config.DAILY_CHAT_LIMIT,
        uploadsToday: usage?.uploads ?? 0,
        uploadLimit: config.DAILY_UPLOAD_LIMIT,
      },
      provider: { name: config.LLM_PROVIDER, privacyNote: PROVIDER_NOTE[config.LLM_PROVIDER] },
    };
  });
}

/**
 * Change the password. Verifies the current password first, then stores a fresh
 * hash. Runs as the user, so RLS permits updating only their own row.
 */
export async function changePassword(
  id: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await withUser(id, async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id } });
    const ok = await verifyPassword(user.passwordHash, currentPassword);
    if (!ok) throw unauthorized('Current password is incorrect.');
    if (await verifyPassword(user.passwordHash, newPassword)) {
      throw badRequest('same_password', 'New password must be different.');
    }
    await tx.user.update({ where: { id }, data: { passwordHash: await hashPassword(newPassword) } });
  });
}

/**
 * Delete the account and everything it owns (cascade). Requires the current
 * password. Runs as the user, so RLS's `self` policy permits deleting only this
 * row — and the FK cascades remove all their documents, chats, etc.
 */
export async function deleteAccount(id: string, password: string): Promise<void> {
  await withUser(id, async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id } });
    const ok = await verifyPassword(user.passwordHash, password);
    if (!ok) throw unauthorized('Password is incorrect.');
    await tx.user.delete({ where: { id } });
  });
}
