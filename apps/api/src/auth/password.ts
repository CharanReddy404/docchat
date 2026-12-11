import { hash, verify } from '@node-rs/argon2';

// argon2id with OWASP-ish parameters. @node-rs/argon2 defaults to Argon2id.
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    // Malformed hash etc. — treat as a failed verification, never throw to the caller.
    return false;
  }
}

// Precomputed hash used to equalize timing when the email doesn't exist, so an
// attacker can't tell "no such user" from "wrong password" by response time.
let dummyHash: string | undefined;

export async function verifyAgainstDummy(password: string): Promise<void> {
  if (!dummyHash) dummyHash = await hash('timing-equalizer-not-a-real-password', OPTIONS);
  await verifyPassword(dummyHash, password);
}
