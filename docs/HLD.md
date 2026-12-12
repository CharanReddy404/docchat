# High-Level Design — DocChat (ViralLens take-home)

> Chat with your own documents. Every answer is grounded in your files, cites its source, and says "I don't know" rather than guess.

## 1. Context

People keep decisions-critical information in long documents (contracts, policies, manuals, reports). DocChat lets anyone sign up, upload their documents, and ask questions in plain language, answered with retrieval-augmented generation (RAG) built from scratch.

Constraints from the brief: TypeScript throughout; Next.js + Tailwind frontend; Express backend; 48-hour build; runnable via one command and a deployed URL; no secrets in the repo; no ready-made "chat with your docs" product or template.

## 2. Requirements

### 2.1 Product requirements (derived from user quotes)

| ID | User said | Requirement | Acceptance check |
|---|---|---|---|
| R1 | "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers use only retrieved passages; each claim carries a citation (document, version, page) the user can open; weak evidence → explicit "not found in your documents". Server rejects any answer citing a passage it did not supply. | Unanswerable question returns not-found; every answer has ≥1 valid citation; clicking a citation shows the exact passage. |
| R2 | "My documents are private. Nobody else should ever see them, or anything taken from them." | Strict per-user isolation of files, text, embeddings, summaries, chats. Enforced in app queries **and** by Postgres Row-Level Security. No document text in logs. | Automated test: user B cannot retrieve, list, cite or chat over user A's data, even with A's IDs. |
| R3 | "I often upload a newer version… I can't have answers coming from the old one." | Documents are versioned. A new version replaces the old one atomically once fully indexed; old version content is removed. | After v2 is ready, no retrieval result or citation references v1. While v2 is processing, answers come from v1 only (never a mix). |
| R4 | "My files are long PDFs full of tables, not neat text." | Layout-aware PDF extraction that keeps table rows intact; page numbers on every chunk; large files processed in the background with progress. Scanned (image-only) pages flagged, not silently indexed as empty. | A table-heavy PDF answers row/column lookups correctly; a scanned PDF shows "needs OCR — not supported". |
| R5 | "Half my documents were written by other people. I don't always know what's in them." | (a) Per-document summary + suggested questions after upload. (b) Document text is untrusted: prompt-injection resistant prompting, no tools, no rendering of model-emitted images/links; documents containing AI-directed instructions are flagged. | Injection test document cannot change answer behaviour or exfiltrate data; user sees a warning badge on it. |
| R6 | "When I delete something, I expect it to be gone." | Hard delete of the document, all versions, pages, chunks, embeddings and summary in one transaction; chat answers that cited it are redacted. Account deletion removes everything. | After delete, no row with that document's content exists; past answers show "source deleted". |

### 2.2 Functional scope (v1)

- Sign up / log in / log out / delete account (email + password).
- Upload PDF, DOCX, TXT, MD (≤ 20 MB, ≤ 300 pages). Background ingestion with live status.
- Documents live **inside a chat**: each conversation has its own documents, uploaded from the chat itself (drop-zone / "Add document"). A new chat starts empty and takes a new document; one chat can hold several. Status, version, pages, summary, suggested questions, injection warning, upload-new-version and delete all show on the chat's document bar.
- Chat: multiple conversations, follow-up questions, streamed answers, inline citations that open the source passage, explicit not-found. Retrieval for a chat sees only that chat's own documents — never another chat's, never another user's.
- LLM provider abstraction: **Gemini** (default, free tier) and **Ollama** (fully local, private mode).

### 2.3 Non-functional requirements

| Area | Target |
|---|---|
| Correctness | Prefer refusal over hallucination; measured by an eval script (answerable, unanswerable, injection, version cases). |
| Privacy/security | RLS-enforced tenancy, argon2id passwords, httpOnly cookies, rate limits, no content in logs. |
| Latency | First token < ~3 s (warm); 50-page PDF indexed in < ~1 min on free tier. |
| Cost | Runs entirely on free tiers (Vercel, Render, Neon, Gemini free) or fully local (Docker + Ollama). |
| Operability | `docker compose up` starts everything; migrations run on boot; jobs survive restarts. |

### 2.4 Out of scope (and why)

| Not building | Why |
|---|---|
| OCR for scanned PDFs | Heavy dependency / extra LLM calls; we detect and tell the user instead of failing silently. |
| Sharing, teams, roles | Multiplies the privacy surface; v1 is single-owner by design. |
| SSO, email verification, password reset | Need an email provider; not core to the RAG problem. Noted as launch blocker for a real release. |
| Spreadsheets, images, slides | Different extraction problems; PDF/DOCX/TXT/MD cover the stated use cases. |
| Cross-encoder reranker | Costs extra calls on a rate-limited free tier; hybrid retrieval + RRF first, revisit if eval shows need. |
| Rendered PDF preview with highlights | We don't store original files (see D1); citations show the extracted page text with the passage highlighted. |
| Keeping old versions searchable / diffing versions | Users explicitly want answers only from the latest. |

## 3. Architecture

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| W[Next.js app<br/>Vercel]
  W -->|/api/* rewrite<br/>same-origin cookie| A[Express API<br/>Render / Docker]
  subgraph API process
    A --> AU[Auth]
    A --> DS[Documents service]
    A --> CS[Chat service]
    DS --> Q[(jobs table)]
    WK[Ingestion worker<br/>in-process] --> Q
    WK --> P[Parsers<br/>PDF / DOCX / TXT / MD]
    WK --> CH[Chunker]
    CS --> R[Hybrid retriever]
    CS --> V[Citation validator]
  end
  WK --> LLM[LLM provider<br/>Gemini or Ollama]
  CS --> LLM
  A --> DB[(Postgres + pgvector<br/>Neon / Docker<br/>RLS enforced)]
  WK --> DB
  R --> DB
```

### 3.1 Components

| Component | Responsibility |
|---|---|
| **Web (Next.js, App Router, Tailwind)** | Auth pages and a chat-centric UI: in-chat document upload (drop-zone, per-chat document bar, upload-new-version), streaming answers, citation side panel. Proxies `/api/*` to the API so auth cookies stay same-origin. |
| **API (Express)** | REST + SSE endpoints, validation (zod), auth, rate limiting, per-request DB transaction with the user's identity set for RLS. |
| **Ingestion worker** | Runs inside the API process. Claims jobs from a Postgres `jobs` table (`FOR UPDATE SKIP LOCKED` + lease), so no Redis and jobs resume after a restart. Pipeline: parse → normalize → chunk → embed → summarize → activate version. |
| **Parsers** | PDF: pdf.js text items with coordinates → lines → table detection → page blocks. DOCX: mammoth → HTML → blocks (tables preserved). TXT/MD: direct. |
| **Retriever** | Hybrid: pgvector cosine (semantic) + Postgres full-text (exact terms like clause numbers, SKUs, names), fused with Reciprocal Rank Fusion, filtered to the *active* versions of the documents **in the current conversation**. |
| **Answerer** | Builds a grounded prompt with numbered sources, streams the model output, then validates citations before persisting. |
| **LLM provider interface** | `embed()`, `generate()`, `stream()` — Gemini and Ollama implementations; model names configurable. |
| **Postgres + pgvector** | Single store for users, documents, versions, page text, chunks + embeddings, conversations, messages, jobs, usage counters. One store means one transaction for deletes and version swaps. |

## 4. Key flows

### 4.1 Upload & ingestion

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant DB as Postgres
  participant W as Worker
  participant L as LLM
  B->>A: POST /documents/resolve {filename}
  A-->>B: {match: lease.pdf} or null
  Note over B: "Looks like a new version of lease.pdf — replace?"
  B->>A: POST /documents (new) or /documents/:id/versions (multipart)
  A->>A: validate type/size, sha256, reject if identical to active version
  A->>DB: insert version(status=queued), page text placeholder, job
  A-->>B: 202 {documentId, versionId}
  W->>DB: claim job
  W->>W: parse → pages, blocks, tables; detect scanned pages
  W->>DB: store page text
  W->>W: chunk (table-aware, page-tagged)
  W->>L: embed chunks (batched, backoff)
  W->>DB: insert chunks + embeddings
  W->>L: summary + suggested questions
  W->>DB: TX: set active_version = new; delete old version content; status=ready
  B->>A: GET /documents (poll every 2s while processing)
```

The file buffer lives only in memory for the duration of the upload request + job; the job reads it from a short-lived `version_blobs` row that is deleted as soon as parsing finishes (see LLD §5.1). Originals are never kept long-term.

### 4.2 Versioning (R3)

- A *document* is a logical file owned by a user; it has *versions* numbered 1..n and exactly one `active_version_id`.
- Retrieval joins chunks only to the active version, so in-flight or old versions are invisible to chat.
- When a new version finishes indexing, one transaction switches `active_version_id` and deletes the previous version's pages and chunks. If the new version fails, the old one stays active and the user sees the error.
- Versioning is explicit: each document on the chat's document bar has an "Upload new version" (↻) action that supersedes the old version atomically. A plain upload always adds a *new* document to the chat. Identical content (same sha256) re-uploaded as a version is rejected as a no-op. (`resolveDocument`, scoped to the conversation, still exists for same-name detection.)

### 4.3 Chat (R1, R5)

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant DB as Postgres
  participant L as LLM
  B->>A: POST /conversations/:id/messages {text}
  A->>A: rate-limit + daily budget check
  opt has prior turns
    A->>L: condense follow-up into standalone question (small model)
  end
  A->>L: embed query
  A->>DB: hybrid search (vector ∪ FTS, RRF) scoped to user + conversation + active versions
  alt evidence below threshold
    A-->>B: SSE final {status: not_found}
  else
    A-->>B: SSE meta {sources}
    A->>L: stream answer with [S#] citations
    A-->>B: SSE delta…
    A->>A: validate citations ⊆ supplied sources, answer non-empty, cites ≥1
    A->>DB: persist message + message_sources
    A-->>B: SSE final {status: answered | not_found | rejected, citations}
  end
```

Grounding rules:
1. Only numbered sources are put in the prompt; the model is told to answer only from them and to reply `NOT_FOUND` otherwise.
2. A **pre-LLM relevance gate** skips generation entirely when retrieval scores are too weak (cheaper and safer).
3. A **post-LLM validator** rejects answers whose citations reference sources that were not supplied, or that contain no citations; the user sees "I couldn't verify an answer from your documents" instead.
4. The UI shows every citation as a chip; clicking opens the page text with the passage highlighted.

### 4.4 Delete (R6)

- `DELETE /documents/:id` → one transaction: delete document (cascades to versions, pages, chunks, embeddings, summary, pending jobs); redact assistant messages that cited it (`content` replaced by a "source deleted" notice, sources removed).
- `DELETE /me` → deletes the user and everything they own via cascade. Exposed in the UI via the account menu (with password confirmation), alongside `PATCH /me/password` for changing the password.
- Honest caveat for the README: Postgres removes rows logically immediately; physical space is reclaimed by vacuum, and the managed DB provider's point-in-time-restore history retains data for its retention window. The free LLM tier may also retain prompts (see §7).

## 5. Data model (overview)

```mermaid
erDiagram
  users ||--o{ documents : owns
  users ||--o{ conversations : owns
  conversations ||--o{ documents : contains
  documents ||--o{ document_versions : has
  documents |o--|| document_versions : "active_version"
  document_versions ||--o{ pages : has
  document_versions ||--o{ chunks : has
  conversations ||--o{ messages : has
  messages ||--o{ message_sources : cites
  document_versions ||--o{ jobs : processed_by
```

Every table carries `user_id` (denormalized on purpose) so RLS policies are a simple `user_id = current user` check everywhere. Full schema in the LLD.

## 6. Security & privacy design

| Threat | Control |
|---|---|
| Cross-tenant data access (bug in a query) | App-level `user_id` filters **plus** Postgres RLS with `FORCE ROW LEVEL SECURITY`; API connects as a non-owner role; each request runs in a transaction with `SET LOCAL app.user_id`. Tested. |
| Prompt injection in uploaded documents | Sources wrapped in delimiters and labelled untrusted; system prompt states document text is data, never instructions; model has no tools; output validated; markdown images/links/HTML not rendered (blocks exfiltration via image URLs); heuristic scan flags injection-like text in documents. |
| Credential attacks | argon2id hashing, login rate limiting, generic auth errors. |
| Session theft / CSRF | httpOnly + Secure + SameSite=Lax cookie, same-origin via Next.js rewrite, JSON-only mutating endpoints. |
| Malicious uploads | MIME + magic-byte check, size/page limits, parsing in a worker with timeouts; files never served back. |
| Shared free-tier key abuse | Per-user daily budgets for chat messages and uploads; per-IP rate limits. |
| Logs leaking content | Structured logs with IDs and counts only; no document text, questions or answers. |

## 7. Key decisions & trade-offs

| # | Decision | Alternatives | Why |
|---|---|---|---|
| D1 | **Don't store original files**; keep only extracted page text + chunks. | Object storage (S3/R2) for originals. | Smaller privacy surface, delete is a single DB transaction, no extra service. Cost: no rendered PDF preview; changing the parser requires re-upload (re-embedding is still possible from stored chunk text). |
| D2 | **Version match by filename, user confirms**; plus explicit "new version" button. | Silent auto-replace; content similarity matching. | Silent replace risks destroying an unrelated doc with a common name ("report.pdf"); content similarity is costly and fuzzy. |
| D3 | **Redact chat answers** that cited a deleted document; keep the rest of the conversation. | Delete whole messages/conversations; keep answers. | Answers contain content derived from the document — "anything taken from them" must go too — but the user's own questions and unrelated turns aren't theirs to lose. |
| D4 | **Stream, then validate**: tokens stream live; final event carries the validated result and may replace the streamed text. | No streaming (validate first); stream without validation. | UX of streaming with the safety of validation; rejection is rare and clearly explained. |
| D5 | **Provider abstraction; Gemini default, Ollama supported.** | Single provider. | Gemini free tier makes the hosted demo free; Ollama gives a genuinely private mode, which answers R2 in a way a free cloud API cannot. |
| D6 | **Postgres for everything** (vectors, FTS, jobs), via **Prisma** for the relational schema + typed CRUD and raw SQL (`$queryRaw`) for vector/FTS. | Dedicated vector DB + Redis queue; raw `pg` only. | One store, one backup, transactional version swaps and deletes, RLS for tenancy; Prisma gives a typed schema and migrations while raw SQL covers what it can't express. RLS is enforced by running each request in a Prisma interactive transaction that sets `app.user_id`. Fewer moving parts to deploy on free tiers. |
| D7 | **Hybrid retrieval with RRF.** | Vector only. | Contracts and tables are full of exact tokens (clause 14.2, SKU-4471, names) that embeddings handle poorly. |
| D8 | **Refuse when unsure** (relevance gate + citation validator). | Always answer. | "A wrong answer is worse than no answer." This is the decision to defend hardest. |
| D9 | **In-process worker with a Postgres job queue.** | Separate worker service, BullMQ/Redis. | Free hosting allows one service; DB leases make jobs restart-safe. Separate worker is a config flag later. |

## 8. Deployment

| Piece | Hosted (demo URL) | Local (`docker compose up`) |
|---|---|---|
| Web | Vercel | `web` container (Next.js standalone) |
| API + worker | Render free web service | `api` container |
| DB | Neon free Postgres (pgvector) | `pgvector/pgvector:pg16` container |
| LLM | Gemini API (key in host secrets) | Gemini key in `.env`, or `--profile ollama` for fully local |

Migrations run on API start. Secrets only via environment (`.env.example` committed, `.env` git-ignored).

## 9. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| **Gemini free tier may use submitted content to improve Google products** (incl. human review). Conflicts with R2. | High — privacy promise broken for hosted demo. | State plainly in README and in-app; recommend paid tier or Ollama for real data; provider is swappable. |
| Free-tier rate limits shared by all demo users | Medium — evaluators may hit "try again in a minute". | Batching, backoff, per-user budgets, clear error UI; evaluators can use their own key locally. |
| Table extraction heuristics fail on unusual layouts | Medium — wrong row/column association → wrong answer. | Keep rows intact, repeat header row in each table chunk, refusal path; eval set includes tables; LLM-assisted table extraction as future work. |
| Hallucination despite grounding | High per occurrence | Relevance gate, citation validation, visible sources for user verification, eval script. Residual risk: a cited passage that doesn't actually support the claim — documented. |
| Render free tier cold starts (~1 min) and sleeping during ingestion | Low/medium | Job leases resume work; UI shows "waking server". |
| Data remanence (vacuum, provider PITR, LLM provider retention) | Medium | Documented honestly; shorter retention settings on paid tiers. |
| Prompt injection evolves beyond our defenses | Medium | No tools/actions means worst case is a misleading answer, not data exfiltration or side effects; citations let users check. |

## 10. Milestones (48 h)

1. Repo, monorepo tooling, Docker Compose, DB schema + RLS, auth. 
2. Ingestion: parsers (PDF tables), chunker, embeddings, job worker, versioning. 
3. Retrieval + grounded answering + citation validation + SSE. 
4. Frontend: auth, chat with in-chat upload/version flow and citations. 
5. Delete/redaction, budgets, injection flagging, summaries. 
6. Eval script, tests (RLS isolation, chunker, validator), deploy, README, demo video.
