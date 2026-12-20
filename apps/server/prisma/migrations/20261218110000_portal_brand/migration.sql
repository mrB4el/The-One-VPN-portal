CREATE TABLE "PortalBrand" (
  "id" INTEGER NOT NULL PRIMARY KEY CHECK ("id" = 1),
  "revision" INTEGER NOT NULL DEFAULT 0,
  "settings" JSONB
);
INSERT INTO "PortalBrand" ("id") VALUES (1);
