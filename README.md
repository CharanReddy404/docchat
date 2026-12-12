# DocChat — chat with your documents

Start a chat, drop in a document (PDF / DOCX / TXT / MD), and ask questions in plain language.
Answers are built with **retrieval-augmented generation written from scratch**: grounded only in
your files, cited to the exact source page, and refused when the documents don't contain the
answer. Each chat has its own documents — **new chat, new document(s)** — and nobody else can
ever see your files or anything derived from them.

> **Live demo:** **https://docchat-gamma.vercel.app** (see [Deployment](#deployment)).
> It's on free tiers, so the first request after idle can take ~50s while the API cold-starts — then it's quick.
> Full design, decisions and trade-offs: [`docs/HLD.md`](docs/HLD.md), [`docs/LLD.md`](docs/LLD.md).
> Working agreement for the AI pair-programmer: [`CLAUDE.md`](CLAUDE.md).

---

## What it does (requirements → how)

| # | Requirement | How DocChat meets it |
|---|---|---|
| R1 | **Trustworthy, cited answers; refuse when unsure.** | Answers use only retrieved passages. A **relevance gate** refuses before calling the model when evidence is weak. A **citation validator** rejects any answer that cites a passage we didn't supply (refuse over hallucinate). Every claim carries a `[S#]` citation you can click to open the exact source page. |
| R2 | **Privacy / per-user isolation.** | Strict per-user isolation enforced by **Postgres Row-Level Security** (`FORCE ROW LEVEL SECURITY`), not just app-level filters. The API connects as a non-owner role; every request runs in a transaction that sets `app.user_id`. Proven in `apps/api/test/rls-isolation.test.ts`. No document text, questions or answers in logs. |
| R3 | **Versioning — no answers from the old version.** | Documents are versioned. Uploading a new version supersedes the old one **atomically** once fully indexed; retrieval only ever sees the active version, and the old version's chunks are deleted. While a new version indexes, answers still come from the current one (never a mix). |
| R4 | **Long PDFs with tables.** | A from-scratch PDF parser (pdf.js) reconstructs lines from positioned glyphs, detects tables by column-gap clustering, keeps rows intact and repeats the header row in each table chunk so a row is never read without its columns. Scanned pages are flagged. |
| R5 | **Documents written by others.** | After upload, each document gets a **summary + suggested questions**. Document text is treated as **untrusted data, never instructions**: it's wrapped in delimiters, the model has no tools, model-emitted images/links/HTML are never rendered (blocks exfiltration), and documents containing AI-directed text get a ⚠ **review** badge. |
| R6 | **Delete means gone.** | Deleting a document hard-deletes it and everything derived from it (versions, chunks, pages, blobs) in one transaction, and **redacts** any past answers that cited it. Deleting a chat cascade-deletes its documents the same way. |

---

## Run it locally (one command)

Prerequisite: a Docker engine — Docker Desktop, or [Colima](https://github.com/abiosoft/colima)
(`brew install colima docker && colima start`).

```bash
cp .env.example .env
# set JWT_SECRET (openssl rand -base64 48) and GEMINI_API_KEY in .env
docker compose up --build
```

- Web: http://localhost:3000
- API health: http://localhost:4000/api/healthz

Get a free Gemini key at https://aistudio.google.com/apikey. Migrations and the DB role run
automatically on API start.

**Fully local, no cloud LLM** (slower, nothing leaves your machine — good for real/private data):

```bash
LLM_PROVIDER=ollama docker compose --profile ollama up --build
# then, once: docker exec -it docchat-ollama-1 ollama pull nomic-embed-text && ollama pull qwen2.5:7b-instruct
```

**No LLM at all** (deterministic offline fake, for a quick look without a key): set `LLM_FAKE=1`.

### Run without Docker (dev)

```bash
npm install
docker compose up -d db                 # Postgres + pgvector
npm run migrate -w @docchat/api         # apply schema (owner role)
npm run db:setup -w @docchat/api        # create the non-owner app role + grants
npm run dev:api                         # http://localhost:4000
npm run dev:web                         # http://localhost:3000
```

---

## How it works

```
Browser ──/api/* (same-origin rewrite)──▶ Next.js ──▶ Express API ──▶ Postgres (+pgvector)
                                                          │                 ▲
                                                   in-process worker ───────┘  (parse→chunk→embed→summarize)
                                                          │
                                                   LLM provider (Gemini | Ollama | fake)
```

The browser only ever talks to the Next.js origin; `/api/*` is rewritten to Express so the auth
cookie stays first-party. One Postgres holds everything — users, documents, versions, page text,
chunks + embeddings, conversations, messages, the ingestion job queue, and usage counters — so
version swaps and deletes are single transactions and there's one thing to back up.

**Ingestion** (background worker, survives restarts via job leases): parse (PDF/DOCX/TXT/MD) →
chunk (headings-aware, tables kept whole) → embed each chunk → summarize + suggest questions →
activate the version atomically.

**Retrieval** (hybrid, from scratch — [`chat/retriever.ts`](apps/api/src/chat/retriever.ts)):
pgvector cosine similarity **∪** Postgres full-text search (for exact tokens like clause numbers,
SKUs, names), fused with **Reciprocal Rank Fusion**, filtered to the active versions of **the
current chat's** documents and enforced by RLS. A relevance gate decides whether to call the model
at all.

**Grounding** ([`chat/prompt.ts`](apps/api/src/chat/prompt.ts),
[`chat/validator.ts`](apps/api/src/chat/validator.ts)): the model gets only the retrieved,
labelled passages and must cite them; the validator discards any answer that cites an unsupplied
source or carries no citation. Answers stream to the browser over SSE.

**Provider-agnostic** ([`llm/provider.ts`](apps/api/src/llm/provider.ts)): Gemini, Ollama, or a
deterministic fake all sit behind one interface, so the data path and tests don't depend on any
vendor.

---

## Key decisions & trade-offs

- **Postgres for everything** (vectors + full-text + job queue) via **Prisma** for the relational
  schema and raw `$queryRaw` for vector/FTS — instead of a dedicated vector DB + Redis. One store,
  one backup, transactional deletes/version-swaps, RLS for tenancy, far fewer moving parts to
  deploy on a free tier.
- **RLS with `FORCE`** over app-level filters only — a forgotten `WHERE user_id = …` can't leak
  another tenant's rows, because the database itself refuses.
- **Don't store original files**; keep only extracted page text + chunks. Smaller privacy surface,
  delete is one transaction. Cost: no pixel-perfect PDF preview — citations show the extracted
  page text with the passage highlighted.
- **Refuse over hallucinate**: relevance gate + citation validator. A correct refusal beats a
  confident wrong answer, even though it sometimes rejects an answer the model actually got right
  (e.g. when a small model forgets to cite).
- **Documents scoped to a chat** (not a shared library): each conversation carries its own
  documents, so "what is this chat about" is always unambiguous and isolation is per-chat as well
  as per-user.
- **Gemini `3.5-flash-lite`** as the default model: the 2.5 line is retired for new API keys, and
  3.x "flash" runs a large, non-disableable thinking budget (~30s/answer). flash-lite is fast and
  grounds well for RAG synthesis. Swap it per-deployment for a larger model.

## What's cut (and why) / future work

- **No cross-encoder reranker** — hybrid retrieval + RRF first; adds latency and calls on a
  rate-limited free tier. Revisit if evaluation shows the need.
- **No OCR for scanned PDFs** — scanned pages are detected and flagged rather than silently
  producing nothing; OCR is future work.
- **No rendered-PDF preview** — a consequence of not storing originals (above).
- **Table extraction is heuristic** — robust for typical layouts; unusual multi-column layouts can
  misalign. Mitigated by keeping rows intact and the refusal path; LLM-assisted extraction later.

## Risks (honest caveats)

- **Gemini free tier may use submitted content to improve Google products** (incl. human review) —
  this conflicts with the privacy promise for the hosted demo. For real/private data, use a paid
  tier or run fully local with **Ollama**; the provider is swappable by design.
- **Hallucination despite grounding** — the validator proves a citation is real, not that the
  cited passage truly supports the claim. Visible sources let the user verify; this residual risk
  is accepted and documented.
- **Free-tier rate limits & cold starts** — shared limits can surface "try again in a minute";
  a sleeping free host wakes on first request. Backoff, per-user budgets and clear error UI soften
  it; evaluators can run locally with their own key.
- **Data remanence** — provider point-in-time backups and LLM-provider retention mean "deleted"
  isn't instantly unrecoverable everywhere; shorter retention on paid tiers.

See [`docs/HLD.md`](docs/HLD.md) §9 for the full risk table.

---

## Where the AI got it wrong (and how it was caught)

This project was built with Claude as a pair-programmer (see [`CLAUDE.md`](CLAUDE.md)). One concrete
miss: the **follow-up question condenser** was contaminated by chat history. To make a follow-up
like "and what about leave?" self-contained, the app rewrites it into a standalone question using
recent turns. An early version of that step echoed the **entire** prompt — history included — so an
off-topic follow-up could come back answered from the **previous** turn instead of the document.
Unit tests passed (they checked the happy path), and it only surfaced during a **live browser test**
of a real follow-up, where the answer was obviously stale. The fix narrowed the condenser to the
latest question only, and the lesson — test the follow-up/condense path with an *unrelated*
follow-up, not just a related one — is recorded so it isn't repeated.

---

## Deployment

**The live demo** runs on free tiers: **Neon** (Postgres + pgvector), **Render** (the API
container, from `apps/api/Dockerfile`), and **Vercel** (the Next.js web). The browser only ever
talks to the Vercel origin; Next.js rewrites `/api/*` to the Render API (`API_URL`), so the auth
cookie stays first-party and there's no CORS. On managed Postgres the API connects as the single
database owner and relies on `FORCE ROW LEVEL SECURITY` for tenant isolation (see
`setup-roles.ts`).

The app is three pieces behind one origin, and runs on free tiers or fully local:

| Piece | Local (`docker compose up`) | Hosted |
|---|---|---|
| Web | `web` container (Next.js standalone) | any Node/Docker host |
| API + worker | `api` container | any Node/Docker host (migrations run on boot) |
| DB | `pgvector/pgvector:pg16` container | any managed Postgres with the `vector` extension |
| LLM | Gemini key in `.env`, or `--profile ollama` | Gemini API key in host secrets |

Secrets are only ever passed via environment — `.env` is git-ignored and **only `.env.example` is
committed**. The hosted deployment sets `GEMINI_API_KEY`, `JWT_SECRET`, and the database URLs as
host secrets; nothing sensitive is in the repo.

---

## Tests

```bash
npm test -w @docchat/api
```

Unit tests (chunker, parsers, validator, provider wiring) run anywhere with the deterministic fake
provider. The **RLS isolation**, ingestion and chat integration tests need a reachable Postgres
with the schema applied; they skip automatically otherwise.

## License

Built for the ViralLens take-home evaluation.
