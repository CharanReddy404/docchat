-- Scope documents to a single conversation. A document is uploaded inside a
-- chat and belongs to it: retrieval for that chat sees only its own documents,
-- and deleting the chat deletes them (and their versions, chunks, pages, blobs,
-- jobs) via cascade. See docs/LLD.md §4.
--
-- The table is empty at this point in the project's history, so the column is
-- added NOT NULL directly with no backfill.

ALTER TABLE "documents" ADD COLUMN "conversation_id" uuid NOT NULL;

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "documents_conversation_id_idx" ON "documents" ("conversation_id");
