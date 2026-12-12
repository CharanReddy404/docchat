/**
 * Creates the non-owner `docchat_app` role and grants it the privileges it needs,
 * then connects the app as that role at runtime (so RLS applies). Idempotent —
 * safe to run on every boot, after `prisma migrate deploy`.
 *
 * Runs as the OWNER (DATABASE_OWNER_URL). Role creation and GRANTs are kept out
 * of the migration because roles are cluster-level, not schema (LLD §4.2).
 *
 * Usage: tsx src/db/setup-roles.ts   (or the compiled dist/ version at boot)
 */
import { PrismaClient } from '../generated/prisma/index.js';

const APP_ROLE = 'docchat_app';

/** Extract the username from a Postgres URL, or '' if it can't be parsed. */
function urlUser(url: string | undefined): string {
  if (!url) return '';
  try {
    return decodeURIComponent(new URL(url).username);
  } catch {
    return '';
  }
}

async function main() {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error('DATABASE_OWNER_URL is required');

  // Managed Postgres (Neon, Render, Supabase, …) often gives a single role that
  // owns the database and may not be allowed to CREATE ROLE. When the runtime
  // (DATABASE_URL) and migration (DATABASE_OWNER_URL) connect as the SAME user,
  // there is no separate app role to make — and because every tenant table uses
  // FORCE ROW LEVEL SECURITY, RLS still applies to that owner, so per-user
  // isolation holds. Skip cleanly in that case.
  if (urlUser(process.env.DATABASE_URL) === urlUser(ownerUrl)) {
    // eslint-disable-next-line no-console
    console.log(
      '[setup-roles] runtime and owner use the same role (managed Postgres); ' +
        'skipping app-role creation. RLS is FORCEd, so tenant isolation still holds.',
    );
    return;
  }

  const appPassword = process.env.DATABASE_APP_PASSWORD;
  if (!appPassword) throw new Error('DATABASE_APP_PASSWORD is required to create the app role');
  // Passwords go into DO-block string literals; double any single quotes.
  const pw = appPassword.replace(/'/g, "''");

  const db = new PrismaClient({ datasourceUrl: ownerUrl });
  try {
    await db.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
          CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${pw}';
        ELSE
          ALTER ROLE ${APP_ROLE} WITH LOGIN PASSWORD '${pw}';
        END IF;
      END $$;
    `);

    await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE};`);
    await db.$executeRawUnsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${APP_ROLE};`,
    );
    await db.$executeRawUnsafe(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`,
    );
    await db.$executeRawUnsafe(
      `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${APP_ROLE};`,
    );
    // Future tables/sequences created by the owner are usable by the app role too.
    await db.$executeRawUnsafe(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE};`,
    );
    await db.$executeRawUnsafe(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE};`,
    );

    // eslint-disable-next-line no-console
    console.log(`[setup-roles] ${APP_ROLE} role ready and granted.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('[setup-roles] failed:', err);
  process.exit(1);
});
