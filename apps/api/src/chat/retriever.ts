import { Prisma, withUser } from '../db/prisma.js';
import { config } from '../config.js';
import { getProvider } from '../llm/index.js';

export interface Candidate {
  chunkId: string;
  documentId: string;
  docName: string;
  versionNo: number;
  pageStart: number;
  pageEnd: number;
  heading: string | null;
  kind: string;
  text: string;
  sim: number | null;
  ftsRank: number | null;
  rrf: number;
}

export interface RetrievalResult {
  candidates: Candidate[];
  hasFts: boolean;
  maxSim: number;
}

const CONTEXT_TOKEN_BUDGET = 6000;
const estTokens = (s: string) => Math.ceil(s.length / 4);

type Row = {
  id: string;
  document_id: string;
  doc_name: string;
  version_no: number;
  page_start: number;
  page_end: number;
  heading: string | null;
  kind: string;
  text: string;
  sim: number | null;
  fts_rank: number | null;
  rrf: number;
};

/**
 * Hybrid retrieval over the user's ACTIVE document versions only (so old/in-flight
 * versions are invisible): vector similarity ∪ full-text, fused with Reciprocal
 * Rank Fusion. Scoped by user_id AND enforced by RLS. See docs/LLD.md §7.1.
 */
export async function retrieve(
  userId: string,
  queryText: string,
  documentIds: string[] | null,
): Promise<RetrievalResult> {
  const provider = getProvider();
  const [qvec] = await provider.embed([queryText], 'query');
  const vecLiteral = `[${qvec!.join(',')}]`;

  const docFilter =
    documentIds && documentIds.length
      ? Prisma.sql`AND d.id = ANY(${documentIds}::uuid[])`
      : Prisma.empty;

  const rows = await withUser(userId, async (tx) => {
    // Widen the HNSW search so the active-version filter still finds enough.
    await tx.$executeRaw`SELECT set_config('hnsw.ef_search', '100', true)`;
    return tx.$queryRaw<Row[]>`
      WITH active AS (
        SELECT d.id AS doc_id, d.active_version_id AS vid, d.name AS doc_name
          FROM documents d
         WHERE d.user_id = ${userId}::uuid AND d.active_version_id IS NOT NULL
         ${docFilter}
      ),
      vec AS (
        SELECT c.id, 1 - (c.embedding <=> ${vecLiteral}::vector) AS sim,
               row_number() OVER (ORDER BY c.embedding <=> ${vecLiteral}::vector) AS r
          FROM chunks c JOIN active a ON c.version_id = a.vid
         WHERE c.user_id = ${userId}::uuid
         ORDER BY c.embedding <=> ${vecLiteral}::vector
         LIMIT 30
      ),
      q AS (
        -- websearch_to_tsquery ANDs the terms, so a natural-language question
        -- ("skills and technologies ...") only matches a chunk containing ALL
        -- of them. Rewrite the AND (&) operators to OR (|) for recall; ranking
        -- still favours chunks that hit more terms, and vector + the relevance
        -- gate keep precision.
        SELECT nullif(
                 replace(websearch_to_tsquery('english', ${queryText})::text, '&', '|'),
                 ''
               )::tsquery AS tsq
      ),
      fts AS (
        SELECT c.id, ts_rank_cd(c.tsv, (SELECT tsq FROM q)) AS rank,
               row_number() OVER (ORDER BY ts_rank_cd(c.tsv, (SELECT tsq FROM q)) DESC) AS r
          FROM chunks c JOIN active a ON c.version_id = a.vid
         WHERE c.user_id = ${userId}::uuid
           AND (SELECT tsq FROM q) IS NOT NULL
           AND c.tsv @@ (SELECT tsq FROM q)
         ORDER BY rank DESC
         LIMIT 30
      ),
      ids AS (SELECT id FROM vec UNION SELECT id FROM fts)
      SELECT c.id, c.document_id, a.doc_name, v.version_no,
             c.page_start, c.page_end, c.heading, c.kind, c.text,
             vec.sim AS sim, fts.rank AS fts_rank,
             coalesce(1.0/(60 + vec.r), 0) + coalesce(1.0/(60 + fts.r), 0) AS rrf
        FROM ids
        JOIN chunks c ON c.id = ids.id
        JOIN active a ON a.vid = c.version_id
        JOIN document_versions v ON v.id = c.version_id
        LEFT JOIN vec ON vec.id = c.id
        LEFT JOIN fts ON fts.id = c.id
       ORDER BY rrf DESC
       LIMIT 12
    `;
  });

  const all: Candidate[] = rows.map((r) => ({
    chunkId: r.id,
    documentId: r.document_id,
    docName: r.doc_name,
    versionNo: r.version_no,
    pageStart: r.page_start,
    pageEnd: r.page_end,
    heading: r.heading,
    kind: r.kind,
    text: r.text,
    sim: r.sim,
    ftsRank: r.fts_rank,
    rrf: Number(r.rrf),
  }));

  // Keep the top-K that fit the context budget.
  const candidates: Candidate[] = [];
  let tokens = 0;
  for (const c of all) {
    if (candidates.length >= config.RETRIEVAL_TOP_K) break;
    tokens += estTokens(c.text);
    if (tokens > CONTEXT_TOKEN_BUDGET && candidates.length > 0) break;
    candidates.push(c);
  }

  const hasFts = all.some((c) => c.ftsRank !== null);
  const maxSim = all.reduce((m, c) => Math.max(m, c.sim ?? 0), 0);
  return { candidates, hasFts, maxSim };
}

/** The relevance gate: should we even call the LLM? (docs/LLD.md §7.1 step 5) */
export function passesRelevanceGate(result: RetrievalResult): boolean {
  if (result.candidates.length === 0) return false;
  // If exact-term (FTS) matches exist, proceed — the model can still decline.
  if (result.hasFts) return true;
  return result.maxSim >= config.RELEVANCE_MIN_SIM;
}
