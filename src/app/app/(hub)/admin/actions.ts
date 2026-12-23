"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { setUserApps } from "@/lib/admin/user-apps";
import { setFamilyCreation } from "@/lib/admin/user-capabilities";
import { replaceUserApps } from "@/lib/app-access";
import { type AppSlug, isAppSlug } from "@/lib/app-slugs";
import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { setCapability } from "@/lib/capabilities";
import { revokeUserOAuthTokens } from "@/lib/mcp-grant";

export type { ActionResult };

const ADMIN_PATH = "/app/admin";

export type SiteRole = "admin" | "user";

/** The role arrives as untyped data once it crosses the server-action
 * boundary, so it is re-checked rather than trusted. */
function isSiteRole(value: unknown): value is SiteRole {
  return value === "admin" || value === "user";
}

/**
 * better-auth throws `APIError`s whose message is already written for a
 * person ("You cannot ban yourself"), so they are surfaced as-is. Anything
 * else is logged and replaced with a neutral message.
 */
function failure(action: string, error: unknown): { ok: false; error: string } {
  const message =
    error && typeof error === "object" && "body" in error
      ? ((error as { body?: { message?: string } }).body?.message ?? null)
      : null;
  if (message) return { ok: false, error: message };
  console.error(`[admin] ${action} failed`, error);
  return { ok: false, error: "Something went wrong. Try again." };
}

/** Apps arrive as untyped data across the server-action boundary, so each
 * one is re-checked; an unknown name rejects the whole request rather than
 * being quietly dropped. */
function parseApps(value: unknown): AppSlug[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((app) => typeof app === "string" && isAppSlug(app))
    ? [...new Set(value as AppSlug[])]
    : null;
}

type AuditInput = {
  actorId: string;
  action: string;
  targetId: string;
  metadata?: Record<string, unknown>;
};

function audit({ actorId, action, targetId, metadata }: AuditInput) {
  return recordAudit({
    actorType: "user",
    actorId,
    userId: targetId,
    action,
    targetType: "user",
    targetId,
    metadata,
  });
}

export async function createUserAction(input: {
  name: string;
  email: string;
  password: string;
  role: SiteRole;
  emailVerified: boolean;
  /** Ignored for an admin, who has every app by role. */
  apps: AppSlug[];
  /** Off unless true; ignored for an admin, who can always create one. */
  canCreateFamily?: boolean;
}): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.create");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (!name) return { ok: false, error: "A name is required." };
  if (!email) return { ok: false, error: "An email address is required." };
  if (input.password.length < 8) {
    return { ok: false, error: "Passwords must be at least 8 characters." };
  }
  if (!isSiteRole(input.role)) return { ok: false, error: "Invalid role." };
  const apps = parseApps(input.apps);
  if (!apps) return { ok: false, error: "Invalid app selection." };

  try {
    // Sign-up is disabled app-wide (`emailAndPassword.disableSignUp`), so an
    // admin creating the account is the only way in. `emailVerified` is set
    // here rather than emailing a link, matching `db/seed.ts`.
    const created = await auth.api.createUser({
      headers: await headers(),
      body: {
        name,
        email,
        password: input.password,
        role: input.role,
        data: { emailVerified: input.emailVerified },
      },
    });

    const granted = input.role === "admin" ? [] : apps;
    await replaceUserApps(created.user.id, granted, admin.id);
    const familyCreation =
      input.role !== "admin" && input.canCreateFamily === true;
    if (familyCreation) {
      await setCapability(created.user.id, "family.create", true, admin.id);
    }

    await audit({
      actorId: admin.id,
      action: "admin.user.created",
      targetId: created.user.id,
      metadata: {
        email,
        role: input.role,
        emailVerified: input.emailVerified,
        apps: granted,
        canCreateFamily: familyCreation,
      },
    });
  } catch (error) {
    return failure("createUser", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

export async function setUserRoleAction(
  userId: string,
  role: SiteRole,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.set_role");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  if (!isSiteRole(role)) return { ok: false, error: "Invalid role." };
  if (userId === admin.id) {
    // Nothing stops a lone admin from locking the whole install out of its
    // own dashboard, so self-demotion is refused outright.
    return { ok: false, error: "You can't change your own role." };
  }

  try {
    await auth.api.setRole({
      headers: await headers(),
      body: { userId, role },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.role_changed",
      targetId: userId,
      metadata: { role },
    });
  } catch (error) {
    return failure("setRole", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

/**
 * Sets exactly which apps `userId` may open. A site admin always has every
 * app, so editing one is refused instead of writing rows that would never
 * be read.
 */
export async function setUserAppsAction(
  userId: string,
  apps: AppSlug[],
): Promise<ActionResult> {
  const result = await setUserApps(userId, apps);
  if (result.ok) revalidatePath(ADMIN_PATH);
  return result;
}

/** Allows or forbids `userId` from creating a family (never touches the
 * family they are in). Site admins always may and can't be edited. */
export async function setFamilyCreationAction(
  userId: string,
  allowed: boolean,
): Promise<ActionResult> {
  const result = await setFamilyCreation(userId, allowed);
  if (result.ok) revalidatePath(ADMIN_PATH);
  return result;
}

export async function banUserAction(
  userId: string,
  reason: string,
  expiresInDays?: number,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.ban");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  const banReason = reason.trim() || undefined;
  const days =
    expiresInDays && Number.isFinite(expiresInDays) && expiresInDays > 0
      ? Math.floor(expiresInDays)
      : undefined;

  try {
    // Banning revokes the user's sessions inside the plugin, so they are
    // signed out everywhere the moment this returns.
    await auth.api.banUser({
      headers: await headers(),
      body: {
        userId,
        banReason,
        ...(days ? { banExpiresIn: days * 24 * 60 * 60 } : {}),
      },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.banned",
      targetId: userId,
      metadata: { reason: banReason ?? null, expiresInDays: days ?? null },
    });
  } catch (error) {
    return failure("banUser", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

export async function unbanUserAction(userId: string): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.unban");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  try {
    await auth.api.unbanUser({
      headers: await headers(),
      body: { userId },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.unbanned",
      targetId: userId,
    });
  } catch (error) {
    return failure("unbanUser", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

export async function revokeUserSessionsAction(
  userId: string,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.revoke_sessions");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  try {
    await auth.api.revokeUserSessions({
      headers: await headers(),
      body: { userId },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.sessions_revoked",
      targetId: userId,
    });
  } catch (error) {
    return failure("revokeUserSessions", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

export async function setUserPasswordAction(
  userId: string,
  newPassword: string,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.set_password");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  if (newPassword.length < 8) {
    return { ok: false, error: "Passwords must be at least 8 characters." };
  }

  try {
    await auth.api.setUserPassword({
      headers: await headers(),
      body: { userId, newPassword },
    });
    // Better Auth writes this through updateMany, whose hook never sees the
    // user id, so connected MCP apps are cut off here. It also leaves every
    // session signed in, and a reset is how an intruder is locked out.
    await revokeUserOAuthTokens(userId);
    await auth.api.revokeUserSessions({
      headers: await headers(),
      body: { userId },
    });
    // The new password is never audited, only the fact of the reset.
    await audit({
      actorId: admin.id,
      action: "admin.user.password_reset",
      targetId: userId,
    });
  } catch (error) {
    return failure("setUserPassword", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

export async function removeUserAction(userId: string): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.remove");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  if (userId === admin.id) {
    return { ok: false, error: "You can't delete your own account here." };
  }

  try {
    await auth.api.removeUser({
      headers: await headers(),
      body: { userId },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.removed",
      targetId: userId,
    });
  } catch (error) {
    return failure("removeUser", error);
  }

  revalidatePath(ADMIN_PATH);
  return { ok: true };
}

/**
 * Swaps the caller's session cookie for a short-lived one belonging to
 * `userId` (the `nextCookies` plugin writes it from this action). The
 * original admin id is kept on the impersonated session as
 * `impersonatedBy`, which is what the banner in the app shell reads.
 */
export async function impersonateUserAction(
  userId: string,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.impersonate");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };

  try {
    await auth.api.impersonateUser({
      headers: await headers(),
      body: { userId },
    });
    await audit({
      actorId: admin.id,
      action: "admin.user.impersonation_started",
      targetId: userId,
    });
  } catch (error) {
    return failure("impersonateUser", error);
  }

  redirect("/app");
}

/** Ends impersonation and restores the admin's own session. Callable by the
 * impersonated session, which is not itself an admin — the plugin checks
 * that the session carries `impersonatedBy`. */
export async function stopImpersonatingAction(): Promise<ActionResult> {
  const requestHeaders = await headers();
  const current = await auth.api.getSession({ headers: requestHeaders });
  const impersonatedBy = current?.session.impersonatedBy;

  try {
    await auth.api.stopImpersonating({ headers: requestHeaders });
    if (impersonatedBy && current) {
      await audit({
        actorId: impersonatedBy,
        action: "admin.user.impersonation_stopped",
        targetId: current.user.id,
      });
    }
  } catch (error) {
    return failure("stopImpersonating", error);
  }

  redirect(ADMIN_PATH);
}
