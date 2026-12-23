import { eq } from "drizzle-orm";
import { cache } from "react";
import { type DbTransaction, db } from "@/lib/db";
import { familySettings } from "@/lib/db/schema/access";
import { member } from "@/lib/db/schema/auth";
import { getFamilySiteSettings } from "@/lib/settings/store";

/**
 * The one place that decides whether Family sharing is on. Two switches, both
 * on by default:
 *
 * - site: a site admin's "Families" switch (`app_settings`), for everyone;
 * - family: the family owner's "Family sharing" switch (`family_settings`).
 *
 * Effective = site AND family. Turning either off only hides: transactions
 * keep their Family marks, and grants and account defaults stay where they
 * are, so turning it back on restores everything exactly. Nothing that reads
 * this state ever rewrites a scope.
 */

export const SITE_FAMILIES_OFF_MESSAGE =
  "Families are turned off by your site admin.";

export const FAMILY_SHARING_OFF_MESSAGE =
  "Family sharing is turned off for your family. Its owner can turn it back on.";

export type FamilySharingState = {
  /** The site admin's switch. */
  site: boolean;
  /** This family's switch; true for someone in no family. */
  family: boolean;
  /** Sharing is live: both are on. Never true when `unavailable`. */
  enabled: boolean;
  /** The switches could not be read. Sharing is treated as off until they
   * can: a missing row means the default (on), a failed read means unknown. */
  unavailable?: boolean;
};

export const FAMILY_SHARING_UNAVAILABLE_MESSAGE =
  "Family sharing is temporarily unavailable. Try again in a moment.";

type Executor = typeof db | DbTransaction;

/** The message for a state that isn't enabled; the site's wins. */
export function sharingOffMessage(
  state: Pick<FamilySharingState, "site" | "unavailable">,
): string {
  if (state.unavailable) return FAMILY_SHARING_UNAVAILABLE_MESSAGE;
  return state.site ? FAMILY_SHARING_OFF_MESSAGE : SITE_FAMILIES_OFF_MESSAGE;
}

/**
 * The state read fresh from `x` (the site switch too, so inside a transaction
 * it never takes a second connection), never throwing. A switch with no row
 * is on by default, but a failed read is unknown, not on: it logs and
 * returns an unavailable, not-enabled state that callers treat as off.
 * Use it inside a transaction, or right after a write; page code uses the
 * memoised `familySharingState`.
 */
export async function readFamilySharingState(
  familyId: string | null,
  x: Executor = db,
): Promise<FamilySharingState> {
  try {
    const site = (await getFamilySiteSettings(x)).enabled;
    let family = true;
    if (familyId) {
      const [row] = await x
        .select({ on: familySettings.sharingEnabled })
        .from(familySettings)
        .where(eq(familySettings.familyId, familyId));
      family = row?.on ?? true;
    }
    return { site, family, enabled: site && family };
  } catch (error) {
    console.error("[family] could not read the sharing switches", error);
    return { site: false, family: false, enabled: false, unavailable: true };
  }
}

const memoised = cache((familyId: string | null) =>
  readFamilySharingState(familyId),
);

/** `readFamilySharingState`, memoised for one request. Stale for the rest of
 * a request that has just changed a switch, so write paths read fresh. */
export function familySharingState(
  familyId: string | null,
): Promise<FamilySharingState> {
  return memoised(familyId);
}

export type SharingOffView = {
  message: string;
  /** The person may switch the family's own switch back on. */
  canTurnOn: boolean;
};

/**
 * What a person in a family sees when sharing is off, or null when it is on
 * (or they are in no family). Only the family's owner can turn their switch
 * back on, and not while the site switch is the reason.
 */
export async function sharingOffView(
  userId: string,
): Promise<SharingOffView | null> {
  const [seat] = await db
    .select({ familyId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  if (!seat) return null;
  const state = await familySharingState(seat.familyId);
  if (state.enabled) return null;
  return {
    message: sharingOffMessage(state),
    canTurnOn: state.site && !state.unavailable && seat.role === "owner",
  };
}
