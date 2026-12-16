-- Session provenance (REVIEW-003 №2): remember which provider issued
-- the session and its policy revision, so removing or rotating a
-- secondary (linkOnly) provider invalidates exactly its sessions.
ALTER TABLE "Session" ADD COLUMN "sourceIssuer" TEXT;
ALTER TABLE "Session" ADD COLUMN "sourceRevision" TEXT;