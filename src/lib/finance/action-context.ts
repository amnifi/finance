import { revalidatePath } from "next/cache";
import { type ActionResult, impersonatorId, requireUser } from "@/lib/actions";
import { recordAudit } from "@/lib/audit";
import { requireFinanceAccess } from "./access";

/**
 * Every Finance mutation edits the caller's own ledger, so the gate is the
 * Finance app alone.
 */
export async function authorize(action: string) {
  const user = await requireUser();
  const access = await requireFinanceAccess(user, action);
  return access ? { user, ownerId: access.ownerId } : null;
}

export async function audit(
  actorId: string,
  ownerId: string,
  action: string,
  targetType: string,
  targetId: string,
  metadata?: Record<string, unknown>,
) {
  // Names and amounts stay out of the audit log: it records who changed what,
  // not a copy of the owner's finances.
  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId,
    userId: ownerId,
    action,
    targetType,
    targetId,
    metadata: impersonatedBy
      ? { ...metadata, impersonatedBy }
      : (metadata ?? null),
  });
}

export function done(): ActionResult {
  revalidatePath("/app/finance", "layout");
  return { ok: true };
}
