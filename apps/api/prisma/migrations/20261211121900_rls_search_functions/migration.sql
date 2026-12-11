-- RLS, search indexes, generated tsvector, and the SECURITY DEFINER functions.
-- These are the pieces Prisma's schema can't express, so they live in their own
-- migration on top of the auto-generated baseline (see docs/LLD.md §4).
-- Applied by `prisma migrate deploy` (and `migrate dev`).

-- ---------------------------------------------------------------------------
-- 1. Full-text column + search indexes
-- ---------------------------------------------------------------------------
-- The baseline created `tsv` as a plain tsvector column. Replace it with a
-- generated column so it always reflects heading+text and never drifts.
-- (A generation expression can't be added in place, so drop and re-add.)
ALTER TABLE "chunks" DROP COLUMN "tsv";
ALTER TABLE "chunks" ADD COLUMN "tsv" tsvector
  GENERATED ALWAYS AS (to_tsvector('english', coalesce("heading", '') || ' ' || "text")) STORED;

-- Vector similarity (cosine) and full-text indexes. On Unsupported-type columns,
-- so they live here rather than in the Prisma schema.
CREATE INDEX "chunks_embedding_hnsw" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "chunks_tsv_idx" ON "chunks" USING gin ("tsv");

-- ---------------------------------------------------------------------------
-- 2. Row-Level Security
-- ---------------------------------------------------------------------------
-- NULL-safe accessor for the per-transaction identity set by withUser().
CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid
  LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- Tenant tables: a row is visible only when its user_id matches the current
-- app user. FORCE so even the table owner is subject to the policy.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'documents','document_versions','version_blobs','pages','chunks',
    'conversations','messages','message_sources','jobs','usage_daily'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())',
      t);
  END LOOP;
END $$;

-- users: a user sees only their own row. Signup/login use the functions below.
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;
CREATE POLICY "self" ON "users" USING ("id" = app_user_id());

-- ---------------------------------------------------------------------------
-- 3. SECURITY DEFINER functions (the "pre-identity" escape hatches)
-- ---------------------------------------------------------------------------
-- These run as the function OWNER (migration role), so they bypass RLS for one
-- narrow operation each. They exist because the app connects as a non-owner
-- role with RLS forced, yet some work must happen BEFORE an identity is known:
--   * auth_find_user / auth_create_user — login & signup, when app.user_id is
--     not set yet, so a normal query on `users` would see zero rows.
--   * claim_job — the worker must pick the next job across ALL users before it
--     knows whose it is. It returns only the ids, then work continues per-user.
-- Each is intentionally minimal: they can do exactly one thing, nothing more.

CREATE FUNCTION auth_find_user(p_email citext)
  RETURNS TABLE("id" uuid, "password_hash" text)
  LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $$ SELECT u.id, u.password_hash FROM users u WHERE u.email = p_email $$;

CREATE FUNCTION auth_create_user(p_email citext, p_hash text)
  RETURNS uuid
  LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $$ INSERT INTO users(email, password_hash) VALUES (p_email, p_hash) RETURNING id $$;

CREATE FUNCTION claim_job()
  RETURNS TABLE("job_id" bigint, "user_id" uuid, "version_id" uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = public AS
  $$
    UPDATE jobs j
       SET status = 'running',
           attempts = j.attempts + 1,
           locked_until = now() + interval '5 minutes'
     WHERE j.id = (
       SELECT id FROM jobs
        WHERE status = 'pending'
           OR (status = 'running' AND locked_until < now())
        ORDER BY id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
     RETURNING j.id, j.user_id, j.version_id
  $$;
