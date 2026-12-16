ALTER TABLE "User" ADD COLUMN "policyRevision" TEXT;
CREATE TABLE "AuthFlow" (
  "id" TEXT PRIMARY KEY,
  "issuer" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "nonce" TEXT NOT NULL,
  "codeVerifier" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "AuthFlow_expiresAt_idx" ON "AuthFlow"("expiresAt");
