"use server";

import { revalidatePath } from "next/cache";
import { type ActionResult, requireUser } from "@/lib/actions";
import {
  BAD_REQUEST,
  parseAssignableRole,
  parseId,
  parseText,
} from "@/lib/family/input";
import * as family from "@/lib/family/service";
import { dismissFamilySetup } from "@/lib/family/setup";

/**
 * Thin wrappers over the family service. The service re-checks the caller's
 * role inside a transaction; these only identify the caller, coerce the
 * untyped arguments a server action can arrive with, and refresh the page.
 * Site-admin wrappers call the `admin*` service functions, which check
 * `requireSiteAdmin` themselves.
 */

export type { ActionResult };

const PATHS = [
  "/app/organization",
  "/app/organization/setup",
  "/app/profile",
  "/app/admin",
] as const;

function refresh<T extends { ok: boolean }>(result: T): T {
  if (result.ok) for (const path of PATHS) revalidatePath(path);
  return result;
}

/** Sharing changes what Finance shows too, not just the Family pages. */
function refreshSharing<T extends { ok: boolean }>(result: T): T {
  if (result.ok) {
    refresh(result);
    revalidatePath("/app/finance", "layout");
  }
  return result;
}

export async function createFamilyAction(
  name: unknown,
): Promise<ActionResult<{ familyId: string }>> {
  const clean = parseText(name);
  if (clean === null) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.createFamily(caller, clean));
}

/** Hides the Overview's "Set up your family" card for the caller only. */
export async function dismissFamilySetupAction(): Promise<ActionResult> {
  const caller = await requireUser();
  const result = await dismissFamilySetup(caller);
  if (result.ok) revalidatePath("/app/finance");
  return result;
}

export async function renameFamilyAction(name: unknown): Promise<ActionResult> {
  const clean = parseText(name);
  if (clean === null) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.renameFamily(caller, clean));
}

/** The owner's "Family sharing" switch. */
export async function setFamilySharingAction(
  enabled: unknown,
): Promise<ActionResult> {
  if (typeof enabled !== "boolean") return BAD_REQUEST;
  const caller = await requireUser();
  return refreshSharing(await family.setFamilySharing(caller, enabled));
}

export async function deleteFamilyAction(): Promise<ActionResult> {
  const caller = await requireUser();
  return refresh(await family.deleteFamily(caller));
}

export async function provisionMemberAction(
  input: unknown,
): Promise<ActionResult<{ userId: string; resent: boolean }>> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const name = parseText(raw.name);
  const email = parseText(raw.email);
  const role = parseAssignableRole(raw.role);
  if (name === null || email === null || role === null) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.provisionMember(caller, { name, email, role }));
}

export async function inviteMemberAction(
  input: unknown,
): Promise<ActionResult<{ invitationId: string }>> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const email = parseText(raw.email);
  const role = parseAssignableRole(raw.role);
  if (email === null || role === null) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.inviteMember(caller, email, role));
}

export async function acceptInvitationAction(
  invitationId: unknown,
): Promise<ActionResult<{ familyId: string }>> {
  const id = parseId(invitationId);
  if (!id) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.acceptInvitation(caller, id));
}

export async function declineInvitationAction(
  invitationId: unknown,
): Promise<ActionResult> {
  const id = parseId(invitationId);
  if (!id) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.declineInvitation(caller, id));
}

export async function cancelInvitationAction(
  invitationId: unknown,
): Promise<ActionResult> {
  const id = parseId(invitationId);
  if (!id) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.cancelInvitation(caller, id));
}

export async function changeMemberRoleAction(
  userId: unknown,
  role: unknown,
): Promise<ActionResult> {
  const id = parseId(userId);
  const next = parseAssignableRole(role);
  if (!id || !next) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.changeMemberRole(caller, id, next));
}

export async function removeMemberAction(
  userId: unknown,
): Promise<ActionResult> {
  const id = parseId(userId);
  if (!id) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.removeMember(caller, id));
}

export async function leaveFamilyAction(): Promise<ActionResult> {
  const caller = await requireUser();
  return refresh(await family.leaveFamily(caller));
}

export async function transferOwnershipAction(
  toUserId: unknown,
): Promise<ActionResult> {
  const id = parseId(toUserId);
  if (!id) return BAD_REQUEST;
  const caller = await requireUser();
  return refresh(await family.transferOwnership(caller, id));
}

// --- site admin -----------------------------------------------------------

export async function adminChangeRoleAction(
  familyId: unknown,
  userId: unknown,
  role: unknown,
): Promise<ActionResult> {
  const fid = parseId(familyId);
  const uid = parseId(userId);
  const next = parseAssignableRole(role);
  if (!fid || !uid || !next) return BAD_REQUEST;
  return refresh(await family.adminChangeRole(fid, uid, next));
}

export async function adminRemoveMemberAction(
  familyId: unknown,
  userId: unknown,
): Promise<ActionResult> {
  const fid = parseId(familyId);
  const uid = parseId(userId);
  if (!fid || !uid) return BAD_REQUEST;
  return refresh(await family.adminRemoveMember(fid, uid));
}

export async function adminTransferOwnershipAction(
  familyId: unknown,
  toUserId: unknown,
): Promise<ActionResult> {
  const fid = parseId(familyId);
  const uid = parseId(toUserId);
  if (!fid || !uid) return BAD_REQUEST;
  return refresh(await family.adminTransferOwnership(fid, uid));
}

export async function adminDeleteFamilyAction(
  familyId: unknown,
): Promise<ActionResult> {
  const fid = parseId(familyId);
  if (!fid) return BAD_REQUEST;
  return refresh(await family.adminDeleteFamily(fid));
}

/** A site admin's switch for one family's "Family sharing". */
export async function adminSetFamilySharingAction(
  familyId: unknown,
  enabled: unknown,
): Promise<ActionResult> {
  const fid = parseId(familyId);
  if (!fid || typeof enabled !== "boolean") return BAD_REQUEST;
  return refreshSharing(await family.adminSetFamilySharing(fid, enabled));
}
