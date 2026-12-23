import { eq } from "drizzle-orm";
import { type ActionResult, impersonatorId } from "@/lib/actions";
import { recordAudit } from "@/lib/audit";
import { canCreateFamily } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { familyIdOf } from "./access";
import { shouldOfferSetup } from "./setup-steps";
import { familySharingState } from "./sharing";

type Person = { id: string; role?: string | null };

/** Hides the Overview's "Set up your family" card for this person. Only ever
 * their own row, and only the card: the flow stays open. */
export async function dismissFamilySetup(
  caller: Person,
): Promise<ActionResult> {
  const updated = await db
    .update(user)
    .set({ familySetupDismissedAt: new Date() })
    .where(eq(user.id, caller.id))
    .returning({ id: user.id });
  if (updated.length === 0) {
    return { ok: false, error: "That account no longer exists." };
  }
  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId: caller.id,
    userId: caller.id,
    action: "family.setup.dismissed",
    targetType: "user",
    targetId: caller.id,
    metadata: impersonatedBy ? { impersonatedBy } : null,
  });
  return { ok: true };
}

export async function isFamilySetupDismissed(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ at: user.familySetupDismissedAt })
    .from(user)
    .where(eq(user.id, userId));
  return Boolean(row?.at);
}

/** Whether to show this person the Overview's setup card. */
export async function offerFamilySetup(person: Person): Promise<boolean> {
  const [mayCreate, familyId, dismissed, state] = await Promise.all([
    canCreateFamily(person),
    familyIdOf(person.id),
    isFamilySetupDismissed(person.id),
    familySharingState(null),
  ]);
  return shouldOfferSetup({
    // Nobody can create a family while a site admin has Families off.
    mayCreate: mayCreate && state.site,
    inFamily: familyId !== null,
    dismissed,
  });
}
