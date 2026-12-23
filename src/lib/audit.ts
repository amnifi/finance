import { getIP } from "better-auth/api";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { newAuditLogId } from "@/lib/ids";
import { clientIpOptions } from "@/lib/security/client-ip";
import { redactDeep } from "@/lib/security/redact";

export type AuditActorType = "user" | "agent" | "system";

export type AuditEntry = {
  actorType: AuditActorType;
  actorId?: string | null;
  userId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
};

/**
 * Audit logging is written from the first endpoint rather than bolted on in a
 * hardening pass. It never throws: losing an audit row is bad, but failing the
 * request that was being audited is worse.
 */
export async function recordAudit(entry: AuditEntry) {
  try {
    await db.insert(auditLogs).values({
      id: newAuditLogId(),
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      userId: entry.userId ?? null,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      metadata: entry.metadata ? redactDeep(entry.metadata) : null,
      ipAddress: entry.ipAddress ?? null,
      userAgent: entry.userAgent ?? null,
    });
  } catch (error) {
    console.error("[audit] failed to write entry", entry.action, error);
  }
}

/**
 * The caller's address, from the header this install trusts
 * (`clientIpOptions`). It feeds audit metadata only, never an authorization
 * decision.
 */
export function clientIp(request: Request): string {
  return clientIpFromHeaders(request.headers);
}

/** `clientIp` for server actions, which have headers but no Request. */
export function clientIpFromHeaders(headers: Headers): string {
  const ipAddress = { ...clientIpOptions(process.env), ipv6Subnet: 128 };
  return getIP(headers, { advanced: { ipAddress } }) ?? "unknown";
}
