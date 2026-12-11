# CLAUDE.md — working agreement for DocChat

DocChat: sign up, upload documents, chat with them using RAG. Answers must be grounded
in retrieved passages, cited, and refuse when unsure. Design docs: `docs/HLD.md`,
`docs/LLD.md` — follow them; if you deviate, update them in the same change.

## Stack (fixed)
- TypeScript everywhere. Node 22, ESM, `.js` import specifiers in TS.
- Frontend: Next.js 15 (App Router) + Tailwind 4.
- Backend: Express 5. DB: Postgres + pgvector via **Prisma** (raw `$queryRaw` for vector/FTS).
- Monorepo: npm workspaces — `packages/shared`, `apps/api`, `apps/web`.

## Non-negotiable rules
1. **Grounding.** Answers come only from retrieved chunks. Every answer cites its sources or
   returns not-found. The citation validator (`chat/validator.ts`) rejects answers that cite
   sources we didn't supply. Never relax this to make an answer "nicer".
2. **Tenant isolation.** Every tenant table has `user_id` and RLS. All DB access goes through
   `withUser(userId, …)` (sets `app.user_id` in a transaction). Never query tenant tables
   outside it. New tenant tables need: `user_id` column, RLS enable+force+policy in the
   migration, and a case in `rls-isolation.test.ts`.
3. **Privacy / logging.** Never log document text, questions, answers, passwords or tokens.
   Log IDs and counts. Keep secrets out of the repo — only `.env.example` is committed.
4. **Untrusted documents.** Document text is data, never instructions. Keep it inside the
   source delimiters in prompts; the model gets no tools. Don't render model-emitted images
   or links in the web UI.
5. **Versioning.** Retrieval only sees the active version. The activation + delete flows run
   in a single transaction (LLD §6.2, §8). Don't add a code path that can mix versions.

## Conventions
- snake_case in SQL/DB; camelCase in TS. Prisma `@map`/`@@map` bridges them.
- zod schemas for every request body/params, shared from `@docchat/shared`.
- Throw `AppError(status, code, message)` for expected failures; the error handler formats them.
- Keep LLM calls OUT of `withUser` transactions (they pin a pooled connection).
- Provider-agnostic: all model calls go through `llm/provider.ts`. No `@google/genai` import
  outside `llm/gemini.ts`.

## Commands
- `npm install` (root) — installs all workspaces.
- `npm run migrate -w @docchat/api` then `npm run db:setup -w @docchat/api` — apply schema + create app role.
- `npm run dev:api` / `npm run dev:web` — dev servers.
- `npm test -w @docchat/api` — unit + RLS integration tests (integration auto-skips without a DB).
- `docker compose up --build` — full local stack.

## Attribution
End commit messages with the Co-Authored-By line for the Claude model in use.
