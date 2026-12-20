CREATE TABLE "SessionPolicy" (
  "id" INTEGER PRIMARY KEY CHECK ("id" = 1),
  "revision" INTEGER NOT NULL DEFAULT 0,
  "limitSeconds" INTEGER CHECK ("limitSeconds" >= 900)
);
INSERT INTO "SessionPolicy" ("id") VALUES (1);
