import { eq } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { isSiteAdmin } from "@/lib/admin/roles";
import { replaceUserApps } from "@/lib/app-access";
import { APP_SLUGS, type AppSlug, isAppSlug } from "@/lib/app-slugs";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { user as userTable } from "@/lib/db/schema/auth";
import { listUsers } from "./queries";

/**
 * The logic behind the admin's app-access control, kept out of the
 * "use server" file so the assistant and MCP tools run exactly what the page
 * runs: the same site-admin check, validation and audit entry.
 */

/** Apps arrive as untyped data across the server-action boundary, so each
 * one is re-checked; an unknown name rejects the whole request rather than
 * being quietly dropped. */
export function parseApps(value: unknown): AppSlug[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((app) => typeof app === "string" && isAppSlug(app))
    ? [...new Set(value as AppSlug[])]
    : null;
}

/**
 * Sets exactly which apps `userId` may open. A site admin always has every
 * app, so editing one is refused instead of writing rows that would never
 * be read.
 */
export async function setUserApps(
  userId: string,
  apps: unknown,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("admin.user.set_apps");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  const wanted = parseApps(apps);
  if (!wanted) return { ok: false, error: "Invalid app selection." };

  const [target] = await db
    .select({ role: userTable.role })
    .from(userTable)
    .where(eq(userTable.id, userId));
  if (!target) return { ok: false, error: "That account no longer exists." };
  if (isSiteAdmin(target.role)) {
    return { ok: false, error: "Admins always have every app." };
  }

  try {
    await replaceUserApps(userId, wanted, admin.id);
    await recordAudit({
      actorType: "user",
      actorId: admin.id,
      userId,
      action: "admin.user.apps_changed",
      targetType: "user",
      targetId: userId,
      metadata: { apps: wanted },
    });
  } catch (error) {
    console.error("[admin] setUserApps failed", error);
    return { ok: false, error: "Something went wrong. Try again." };
  }
  return { ok: true };
}

export type UserAppsRow = {
  userId: string;
  name: string;
  email: string;
  siteAdmin: boolean;
  /** Every app for a site admin, else the granted ones. */
  apps: AppSlug[];
  /** May start a family: always true for a site admin. */
  canCreateFamily: boolean;
};

/** People and the apps each may open, for a site admin. */
export async function listUserApps(options: {
  search?: string;
  limit: number;
  offset: number;
}): Promise<ActionResult<UserAppsRow[]>> {
  const admin = await requireSiteAdmin("admin.user.list_apps");
  if (!admin) return { ok: false, error: ADMIN_DENIED_ERROR };
  const rows = await listUsers({
    search: options.search,
    limit: options.limit,
    offset: options.offset,
  });
  return {
    ok: true,
    data: rows.map((row) => ({
      userId: row.id,
      name: row.name,
      email: row.email,
      siteAdmin: row.isAdmin,
      apps: row.isAdmin ? [...APP_SLUGS] : row.apps,
      canCreateFamily: row.canCreateFamily,
    })),
  };
}
