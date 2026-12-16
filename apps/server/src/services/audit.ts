import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";

export interface AuditInput {
  actorType: string; // "user" | "operator" | "admin" | "system" | "idp"
  actorId?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  backendId?: number;
  success: boolean;
  metadata?: Record<string, unknown>;
}

const SECRET_KEY_RE =
  /(subscription|secret|token|password|credential|apiKey|api_key|privateKey|private_key|accessToken|access_token)/i;

/**
 * Recursively redact anything that looks like a secret from audit metadata.
 * Subscription URLs are bearer secrets (§18) — they never reach the audit log.
 */
export function redactMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (Array.isArray(value)) {
    return value.map((v) => redactMetadata(v, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY_RE.test(key)
        ? "[redacted]"
        : redactMetadata(val, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Append-only audit writer (§16). This module only ever inserts;
 * there is no update/delete path by design.
 */
export async function recordAudit(
  db: Pick<PrismaClient, "auditEvent">,
  input: AuditInput,
): Promise<void> {
  await db.auditEvent.create({
    data: {
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      action: input.action,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      backendId: input.backendId ?? null,
      success: input.success,
      metadataJson: redactMetadata(input.metadata ?? {}) as Prisma.InputJsonValue,
    },
  });
}