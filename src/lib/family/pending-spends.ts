import { and, eq, type SQL } from "drizzle-orm";
import { impersonatorId } from "@/lib/actions";
import type { DbTransaction } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { financeTransactions } from "@/lib/db/schema/finance";
import { newAuditLogId } from "@/lib/ids";
import { redactDeep } from "@/lib/security/redact";

/**
 * Why a member's pending spend was cancelled rather than decided by its
 * owner. Each is a way the facts that allowed the submission stopped holding.
 */
export type CancelReason =
  | "grant_revoked"
  | "membership_ended"
  | "family_deleted"
  /** Found already invalid when the owner went to approve it. */
  | "stale";

/** Which pending spends a cancellation covers; every field narrows it. */
export type CancelScope = {
  familyId: string;
  /** One specific spend. */
  id?: string;
  /** Spends submitted by this person. */
  submitterId?: string;
  /** Spends on this person's ledger. */
  ownerId?: string;
  /** Spends on this account. */
  accountId?: string;
};

/**
 * Removes the pending spends `scope` covers, without posting, in the caller's
 * transaction, and records one audit entry per row in that same transaction so
 * the removal and its trail commit or roll back together.
 *
 * Deleting is the cancellation: a pending row never posted and is never in
 * the Family book, so nothing needs reversing, and keeping a dead row in the
 * owner's ledger would only leave something to explain. The audit entry (ids
 * only, never the amount or description) is the record.
 *
 * Every path that ends one of the facts a submission depends on calls this
 * (revoking Can use, ending a membership, deleting the family), so a stale
 * submission cannot outlive its permission. Approval re-verifies the same
 * facts under a lock, which covers a change that races it.
 */
export async function cancelPendingSpends(
  tx: DbTransaction,
  scope: CancelScope,
  reason: CancelReason,
): Promise<string[]> {
  const t = financeTransactions;
  const conditions: SQL[] = [
    eq(t.status, "awaiting_approval"),
    eq(t.sharedFamilyId, scope.familyId),
  ];
  if (scope.id) conditions.push(eq(t.id, scope.id));
  if (scope.submitterId)
    conditions.push(eq(t.spentByUserId, scope.submitterId));
  if (scope.ownerId) conditions.push(eq(t.userId, scope.ownerId));
  if (scope.accountId) conditions.push(eq(t.accountId, scope.accountId));

  const removed = await tx
    .delete(t)
    .where(and(...conditions))
    .returning({ id: t.id, ownerId: t.userId, spentBy: t.spentByUserId });
  if (removed.length === 0) return [];

  const impersonatedBy = await impersonatorId();
  await tx.insert(auditLogs).values(
    removed.map((row) => ({
      id: newAuditLogId(),
      actorType: "system" as const,
      actorId: null,
      userId: row.ownerId,
      action: "family.spend.cancelled",
      targetType: "finance_transaction",
      targetId: row.id,
      metadata: redactDeep({
        familyId: scope.familyId,
        reason,
        submittedBy: row.spentBy,
        ...(impersonatedBy ? { impersonatedBy } : {}),
      }),
    })),
  );
  return removed.map((row) => row.id);
}
