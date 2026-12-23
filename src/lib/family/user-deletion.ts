import { APIError } from "better-auth/api";
import { and, asc, eq, ne } from "drizzle-orm";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { member } from "@/lib/db/schema/auth";
import { dissolve, lockFamily, onMembershipEnded } from "./membership";

/**
 * What must happen to a person's family life before their user row goes.
 * Deleting the row cascades their membership away silently: an owner's
 * family would be left with nobody in charge, and their pending spends and
 * shares would linger. So this runs first, in one transaction, under the
 * family's lock, and ends the membership the normal way.
 *
 * `self` is the person deleting their own account: an owner who still has
 * people in the family is refused (they choose a successor or delete the
 * family themselves). `admin` is a site admin removing the account, which
 * can't be refused halfway: ownership passes to the longest-standing admin,
 * else the longest-standing member, and a family left with nobody is deleted.
 *
 * Idempotent: with no membership left it does nothing, so it is safe to run
 * from both Better Auth's `beforeDelete` (self-service, before it touches
 * sessions or accounts) and the user-table `delete.before` hook (every path,
 * including the admin one, which has no `beforeDelete`).
 */
export async function prepareUserDeletion(
  userId: string,
  mode: "self" | "admin",
): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    const [mine] = await tx
      .select({ familyId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId))
      .limit(1);
    if (!mine) return null;
    const { familyId } = mine;
    await lockFamily(tx, familyId);
    // Read again under the lock: a transfer may have just moved the seat.
    const [seat] = await tx
      .select({ role: member.role })
      .from(member)
      .where(
        and(eq(member.organizationId, familyId), eq(member.userId, userId)),
      );
    if (!seat) return null;

    if (seat.role !== "owner") {
      await onMembershipEnded(tx, familyId, userId);
      await tx
        .delete(member)
        .where(
          and(eq(member.organizationId, familyId), eq(member.userId, userId)),
        );
      return { familyId, action: "family.member.left" as const };
    }

    const others = await tx
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(
        and(eq(member.organizationId, familyId), ne(member.userId, userId)),
      )
      .orderBy(asc(member.createdAt), asc(member.id));
    if (others.length === 0) {
      await dissolve(tx, familyId);
      return { familyId, action: "family.deleted" as const };
    }
    if (mode === "self") {
      throw APIError.from("BAD_REQUEST", {
        code: "FAMILY_OWNER_HAS_MEMBERS",
        message:
          "You own a family with other people in it. Transfer ownership or delete the family before deleting your account.",
      });
    }
    const successor = others.find((row) => row.role === "admin") ?? others[0];
    await onMembershipEnded(tx, familyId, userId);
    await tx
      .delete(member)
      .where(
        and(eq(member.organizationId, familyId), eq(member.userId, userId)),
      );
    await tx
      .update(member)
      .set({ role: "owner" })
      .where(
        and(
          eq(member.organizationId, familyId),
          eq(member.userId, successor.userId),
        ),
      );
    return {
      familyId,
      action: "family.ownership_transferred" as const,
      successorId: successor.userId,
    };
  });
  if (!outcome) return;
  await recordAudit({
    actorType: "system",
    actorId: "account-removal",
    userId,
    action: outcome.action,
    targetType: "family",
    targetId: outcome.familyId,
    metadata: {
      familyId: outcome.familyId,
      reason: "account_removed",
      ...("successorId" in outcome ? { successorId: outcome.successorId } : {}),
    },
  });
}
