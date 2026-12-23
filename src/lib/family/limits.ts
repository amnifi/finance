/** Most people one family can hold, the owner included. */
export const FAMILY_MEMBER_LIMIT = 12;

/** Roles a family member can hold. Better Auth's own defaults, so its
 * server-side permission checks keep working for the calls we make. */
export const FAMILY_ROLES = ["owner", "admin", "member"] as const;
export type FamilyRole = (typeof FAMILY_ROLES)[number];

export function isFamilyRole(value: string): value is FamilyRole {
  return (FAMILY_ROLES as readonly string[]).includes(value);
}

const RANK: Record<FamilyRole, number> = { member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: FamilyRole, min: FamilyRole): boolean {
  return RANK[role] >= RANK[min];
}
