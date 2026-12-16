// No fallback: Prisma migrations and resets must only target the disposable DB.
export function testDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const raw = env.TEST_DATABASE_URL;
  const match = raw?.match(/^postgresql:\/\/portal_test:[A-Za-z0-9]+@127\.0\.0\.1:([1-9]\d{3,4})\/portal_test$/);
  const port = Number(match?.[1]);
  if (!raw || !match || port < 1024 || port > 65535) {
    throw new Error("Invalid TEST_DATABASE_URL");
  }
  if (env.DATABASE_URL !== undefined) {
    let name: string;
    try {
      name = decodeURIComponent(new URL(env.DATABASE_URL).pathname);
    } catch {
      throw new Error("Invalid TEST_DATABASE_URL");
    }
    // Conservative across aliases, ports and roles: reserve this database name.
    if (name === "/portal_test") throw new Error("Invalid TEST_DATABASE_URL");
  }
  return raw;
}
