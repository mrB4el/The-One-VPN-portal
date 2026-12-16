BEGIN;
-- Block concurrent writers until both the copy and ownership check complete.
LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE "ExternalIdentity" (
  "issuer" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "userId" INTEGER NOT NULL,
  "directoryObjectId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExternalIdentity_pkey" PRIMARY KEY ("issuer", "subject"),
  CONSTRAINT "ExternalIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "ExternalIdentity_userId_issuer_key" ON "ExternalIdentity"("userId", "issuer");
INSERT INTO "ExternalIdentity" (issuer,subject,"userId","directoryObjectId")
SELECT issuer,subject,id,"externalId" FROM "User";
DO $$ BEGIN
  IF (SELECT count(*) FROM "User") <> (SELECT count(*) FROM "ExternalIdentity") OR EXISTS (
    SELECT FROM "User" u LEFT JOIN "ExternalIdentity" e USING (issuer,subject)
    WHERE e."userId" IS DISTINCT FROM u.id OR e."directoryObjectId" IS DISTINCT FROM u."externalId"
  ) THEN RAISE EXCEPTION 'External identity backfill mismatch'; END IF;
END $$;
COMMIT;
