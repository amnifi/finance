import { and, eq, inArray } from "drizzle-orm";
import { cache } from "react";
import { isSiteAdmin } from "@/lib/admin/roles";
import { db } from "@/lib/db";
import { type Capability, userCapability } from "@/lib/db/schema/access";

type CapabilityUser = { id: string; role?: string | null };

/** Shown to someone without the permission who tries to create a family. */
export const FAMILY_CREATE_DENIED_ERROR =
  "Your site admin hasn't allowed you to create a family. You can still join one if you're invited.";

/** One lookup per request however many pages and actions ask. */
const heldCapabilities = cache(
  async (userId: string): Promise<Capability[]> => {
    const rows = await db
      .select({ capability: userCapability.capability })
      .from(userCapability)
      .where(eq(userCapability.userId, userId));
    return rows.map((row) => row.capability);
  },
);

/** Whether `user` holds `capability`: always for a site admin, else only with
 * a grant. There is no default grant, for new or existing accounts. */
export async function hasCapability(
  user: CapabilityUser,
  capability: Capability,
): Promise<boolean> {
  if (isSiteAdmin(user.role)) return true;
  return (await heldCapabilities(user.id)).includes(capability);
}

/** May `user` create a family? Joining one never needs this. */
export function canCreateFamily(user: CapabilityUser): Promise<boolean> {
  return hasCapability(user, "family.create");
}

/** Grants or revokes `capability`; granting twice keeps the first grantor.
 * The caller has already checked it may do this. */
export async function setCapability(
  userId: string,
  capability: Capability,
  allowed: boolean,
  grantedBy: string,
): Promise<void> {
  if (allowed) {
    await db
      .insert(userCapability)
      .values({ userId, capability, grantedBy })
      .onConflictDoNothing();
    return;
  }
  await db
    .delete(userCapability)
    .where(
      and(
        eq(userCapability.userId, userId),
        eq(userCapability.capability, capability),
      ),
    );
}

/** The ids among `userIds` holding `capability` by grant, for the admin list
 * (site admins appear with no rows; callers treat them as allowed). */
export async function grantedUserIds(
  userIds: string[],
  capability: Capability,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .select({ userId: userCapability.userId })
    .from(userCapability)
    .where(
      and(
        inArray(userCapability.userId, userIds),
        eq(userCapability.capability, capability),
      ),
    );
  return new Set(rows.map((row) => row.userId));
}
