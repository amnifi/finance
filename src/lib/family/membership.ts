import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, or } from "drizzle-orm";
import type { DbTransaction } from "@/lib/db";
import {
  invitation,
  member,
  organization,
  session,
} from "@/lib/db/schema/auth";
import {
  financeAccountShare,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { asRole } from "./access";
import { FAMILY_MEMBER_LIMIT, type FamilyRole, roleAtLeast } from "./limits";
import { cancelPendingSpends } from "./pending-spends";

/** A refusal the person should read. Thrown inside a transaction so
 * everything before it rolls back; the service turns it into an
 * `ActionResult`. */
export class FamilyError extends Error {}

/** `FamilyError` for a permission refusal, so the service can audit it. */
export class FamilyDenied extends FamilyError {}

export function refuse(message: string): never {
  throw new FamilyError(message);
}

/**
 * Locks the family's row for the rest of the transaction. Every capacity
 * check and membership write holds this lock, so two accepts racing for the
 * last seat run one after the other and the second sees a full family.
 */
export async function lockFamily(tx: DbTransaction, familyId: string) {
  const [row] = await tx
    .select({ id: organization.id, name: organization.name })
    .from(organization)
    .where(eq(organization.id, familyId))
    .for("update");
  if (!row) refuse("That family no longer exists.");
  return row;
}

export async function roleInTx(
  tx: DbTransaction,
  familyId: string,
  userId: string,
): Promise<FamilyRole | null> {
  const [row] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, familyId), eq(member.userId, userId)))
    .limit(1);
  return row ? asRole(row.role) : null;
}

export async function requireRoleInTx(
  tx: DbTransaction,
  familyId: string,
  userId: string,
  min: FamilyRole,
): Promise<FamilyRole> {
  const role = await roleInTx(tx, familyId, userId);
  if (!role || !roleAtLeast(role, min)) {
    throw new FamilyDenied("You don't have permission to do that.");
  }
  return role;
}

export async function assertRoom(tx: DbTransaction, familyId: string) {
  const [row] = await tx
    .select({ total: count() })
    .from(member)
    .where(eq(member.organizationId, familyId));
  if ((row?.total ?? 0) >= FAMILY_MEMBER_LIMIT) {
    refuse(`A family holds at most ${FAMILY_MEMBER_LIMIT} people.`);
  }
}

/** Adds `userId`, which must already hold the family lock. The unique index
 * on `member.user_id` is what finally refuses a second family. */
export async function insertMember(
  tx: DbTransaction,
  familyId: string,
  userId: string,
  role: FamilyRole,
) {
  await tx
    .insert(member)
    .values({ id: randomUUID(), organizationId: familyId, userId, role });
}

/** Cancels the pending invitations `inviterId` sent for `familyId`: an
 * invitation carries its sender's authority, so it ends with that authority
 * (they left, were removed, were demoted, or their account is going). */
export async function cancelInvitationsFrom(
  tx: DbTransaction,
  familyId: string,
  inviterId: string,
) {
  await tx
    .update(invitation)
    .set({ status: "canceled" })
    .where(
      and(
        eq(invitation.organizationId, familyId),
        eq(invitation.inviterId, inviterId),
        eq(invitation.status, "pending"),
      ),
    );
}

/**
 * Runs inside the same transaction as every membership ending (a removal, a
 * member leaving, or the family being deleted), after the caller has decided
 * it may happen and before the member row goes.
 *
 * Contract: anything that must stop being true the moment someone is no
 * longer in `familyId` is cleaned up here, so it can never be skipped by one
 * of the paths that end a membership.
 *
 * Today that is the session's "active family" pointer, which would otherwise
 * keep naming a family they've left, every account grant that involves them
 * in this family (grants given to them, and grants they gave on their own
 * accounts; rejoining therefore needs fresh grants), the invitations they
 * sent, and the pending spends
 * they submitted or that wait on their accounts: those never post. Rows they shared as
 * Family stay bound to the family; whether anyone can still see them is for
 * the Family reads to decide, from current membership.
 */
export async function onMembershipEnded(
  tx: DbTransaction,
  familyId: string,
  userId: string,
) {
  await tx
    .update(session)
    .set({ activeOrganizationId: null })
    .where(
      and(
        eq(session.userId, userId),
        eq(session.activeOrganizationId, familyId),
      ),
    );
  await cancelInvitationsFrom(tx, familyId, userId);
  await cancelPendingSpends(
    tx,
    { familyId, submitterId: userId },
    "membership_ended",
  );
  await cancelPendingSpends(
    tx,
    { familyId, ownerId: userId },
    "membership_ended",
  );
  await tx
    .delete(financeAccountShare)
    .where(
      and(
        eq(financeAccountShare.familyId, familyId),
        or(
          eq(financeAccountShare.granteeId, userId),
          inArray(
            financeAccountShare.accountId,
            tx
              .select({ id: financeAccounts.id })
              .from(financeAccounts)
              .where(eq(financeAccounts.userId, userId)),
          ),
        ),
      ),
    );
}

/**
 * Ends all Finance sharing with a family that is being deleted: every grant
 * goes, pending spends are cancelled unposted, and every row shared with it
 * goes back to Personal (scope and family together, as the table's check
 * requires; a pending row would break that check, so it goes first). `spent_by_user_id` stays, so who
 * spent it is still on record. Runs in the deletion's own transaction, before
 * the family row goes.
 */
export async function releaseFamilySharing(
  tx: DbTransaction,
  familyId: string,
) {
  await cancelPendingSpends(tx, { familyId }, "family_deleted");
  await tx
    .delete(financeAccountShare)
    .where(eq(financeAccountShare.familyId, familyId));
  await tx
    .update(financeTransactions)
    .set({ scope: "personal", sharedFamilyId: null })
    .where(eq(financeTransactions.sharedFamilyId, familyId));
}

/** Removes everyone, ends each membership properly, then the family. */
export async function dissolve(
  tx: DbTransaction,
  familyId: string,
): Promise<number> {
  const people = await tx
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, familyId));
  for (const person of people) {
    await onMembershipEnded(tx, familyId, person.userId);
  }
  await releaseFamilySharing(tx, familyId);
  // Members and invitations go with it (ON DELETE CASCADE).
  await tx.delete(organization).where(eq(organization.id, familyId));
  return people.length;
}
