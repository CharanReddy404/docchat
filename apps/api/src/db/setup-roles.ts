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

async function main() {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  const appPassword = process.env.DATABASE_APP_PASSWORD;
  if (!ownerUrl || !appPassword) {
    throw new Error('DATABASE_OWNER_URL and DATABASE_APP_PASSWORD are required');
  }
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
