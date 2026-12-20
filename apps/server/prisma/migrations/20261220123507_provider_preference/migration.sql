CREATE TABLE "ProviderPreference" (
  "registration" TEXT NOT NULL PRIMARY KEY,
  "revision" UUID NOT NULL,
  "label" VARCHAR(64) NOT NULL,
  "paused" BOOLEAN NOT NULL DEFAULT false
);
