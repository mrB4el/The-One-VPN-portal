CREATE TABLE "PortalSetup" (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  "passwordHash" TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  settings JSONB,
  secret TEXT
);
INSERT INTO "PortalSetup" (id) VALUES (1);
