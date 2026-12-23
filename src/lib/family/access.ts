import { eq, inArray } from "drizzle-orm";
import { impersonatorId } from "@/lib/actions";
import { recordAudit } from "@/lib/audit";
import { type DbTransaction, db } from "@/lib/db";
import { member, organization, user } from "@/lib/db/schema/auth";
import { type FamilyRole, isFamilyRole, roleAtLeast } from "./limits";

/** Anyone acting: a session user, or an MCP caller resolved to one. */
export type FamilyCaller = { id: string; role?: string | null };

export type FamilyMember = {
  userId: string;
  name: string;
  email: string;
  role: FamilyRole;
  joinedAt: Date;
};

export type Family = {
  familyId: string;
  name: string;
  role: FamilyRole;
  members: FamilyMember[];
};

/** Anything unrecognised is treated as the weakest role, never a stronger one. */
export function asRole(value: string): FamilyRole {
  return isFamilyRole(value) ? value : "member";
}

/** Just the id of the family `userId` is in now, or null: the cheap check for
 * "is this person in a family". Pass a transaction to read inside it. */
export async function familyIdOf(
  userId: string,
  executor: typeof db | DbTransaction = db,
): Promise<string | null> {
  const [row] = await executor
    .select({ familyId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  return row?.familyId ?? null;
}

/** The family `userId` belongs to, with its people, or null. A person is in
 * at most one family (a unique index on `member.user_id`). */
export async function getFamilyFor(userId: string): Promise<Family | null> {
  const [mine] = await db
    .select({
      familyId: organization.id,
      name: organization.name,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, userId))
    .limit(1);
  if (!mine) return null;

  const rows = await db
    .select({
      userId: member.userId,
      name: user.name,
      email: user.email,
      role: member.role,
      joinedAt: member.createdAt,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.organizationId, mine.familyId))
    .orderBy(member.createdAt, member.id);

  return {
    familyId: mine.familyId,
    name: mine.name,
    role: asRole(mine.role),
    members: rows.map((row) => ({ ...row, role: asRole(row.role) })),
  };
}

export type UserFamily = { familyId: string; name: string; role: FamilyRole };

/**
 * The family of each of `userIds`, in one query, for listings such as the
 * site admin's users table. People in no family are absent from the map.
 * Membership only; callers decide who may see it (the admin page is
 * site-admin only).
 */
export async function familiesByUser(
  userIds: string[],
): Promise<Map<string, UserFamily>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      userId: member.userId,
      familyId: organization.id,
      name: organization.name,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(inArray(member.userId, userIds));
  return new Map(
    rows.map((row) => [
      row.userId,
      { familyId: row.familyId, name: row.name, role: asRole(row.role) },
    ]),
  );
}

/** Ids of everyone currently in the family. */
export async function familyMemberIds(familyId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, familyId));
  return rows.map((row) => row.userId);
}

export async function auditFamilyDenied(
  caller: FamilyCaller,
  action: string,
  details: Record<string, unknown>,
) {
  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId: caller.id,
    userId: caller.id,
    action: "family.access.denied",
    targetType: "family",
    targetId: typeof details.familyId === "string" ? details.familyId : null,
    metadata: {
      action,
      ...details,
      ...(impersonatedBy ? { impersonatedBy } : {}),
    },
  });
}

/**
 * The caller's family and role, once they hold at least `min`. A refusal is
 * audited (never a silent 403) and returns null. Every family operation calls
 * this first, then re-reads the role inside its transaction, because the role
 * could change between the two.
 */
export async function requireFamilyRole(
  caller: FamilyCaller,
  min: FamilyRole,
  action: string,
): Promise<{ familyId: string; role: FamilyRole } | null> {
  const [mine] = await db
    .select({ familyId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, caller.id))
    .limit(1);
  const role = mine ? asRole(mine.role) : null;
  if (mine && role && roleAtLeast(role, min)) {
    return { familyId: mine.familyId, role };
  }
  await auditFamilyDenied(caller, action, {
    familyId: mine?.familyId ?? null,
    requiredRole: min,
    actualRole: role,
  });
  return null;
}
