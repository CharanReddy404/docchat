# DocChat — chat with your documents

Sign up, upload your documents (PDF / DOCX / TXT / MD), and ask questions in plain language.
Answers are built with retrieval-augmented generation: grounded in your files, cited to the
source page, and refused when the documents don't contain the answer.

> **Status:** scaffold (step 1–2 of the build plan). Monorepo, database schema with
> row-level security, and the service skeleton are in place. Auth, ingestion, retrieval and
> the chat UI follow. See [`docs/HLD.md`](docs/HLD.md) and [`docs/LLD.md`](docs/LLD.md) for the
> full design, decisions and trade-offs.

## Stack

- **Frontend:** Next.js 15 (App Router) + Tailwind CSS 4
- **Backend:** Express 5, TypeScript (ESM)
- **Database:** PostgreSQL + pgvector, via Prisma (with raw SQL for vector + full-text search)
- **LLM:** Gemini (default) or Ollama (fully local, private) behind one provider interface
- **Monorepo:** npm workspaces — `packages/shared`, `apps/api`, `apps/web`

## Run it locally (one command)

Prerequisites: a Docker engine — Docker Desktop, or [Colima](https://github.com/abiosoft/colima)
(`brew install colima docker && colima start`).

```bash
cp .env.example .env
# set JWT_SECRET (openssl rand -base64 48) and GEMINI_API_KEY in .env
docker compose up --build
```

- Web: http://localhost:3000
- API health: http://localhost:4000/api/healthz

Fully local, no cloud LLM (slower, more private):

```bash
LLM_PROVIDER=ollama docker compose --profile ollama up --build
```

## Run without Docker (dev)

```bash
npm install
# start Postgres with pgvector (or use the compose db service): docker compose up -d db
npm run migrate -w @docchat/api     # apply schema (owner role)
npm run db:setup -w @docchat/api    # create the non-owner app role + grants
npm run dev:api                     # http://localhost:4000
npm run dev:web                     # http://localhost:3000
```

## How the pieces fit

The browser only ever talks to the Next.js origin; `/api/*` is rewritten to the Express API,
which keeps the auth cookie first-party. The API, an in-process ingestion worker, and a single
Postgres (vectors, full-text, and the job queue all live there) make up the backend. Every
request runs in a transaction that sets the current user, so Postgres row-level security
enforces that users only ever see their own data — tested in `apps/api/test/rls-isolation.test.ts`.

## Security & privacy

- Per-user isolation enforced by Postgres RLS (not just app-level filters).
- Passwords hashed with argon2id; sessions in httpOnly cookies.
- No document text, questions or answers in logs.
- Secrets only via environment; `.env` is git-ignored, only `.env.example` is committed.
- Uploaded documents are treated as untrusted input (prompt-injection resistant).

See the HLD's risks section for the honest caveats (including the Gemini free-tier privacy
trade-off and data-remanence limits).

## Tests

```bash
npm test -w @docchat/api
```

Unit tests run anywhere. The RLS integration test needs a reachable Postgres with the schema
applied; it skips automatically otherwise.

## License

For evaluation as part of the ViralLens take-home.
