import { and, eq, inArray } from "drizzle-orm";
import { cache } from "react";
import { impersonatorId } from "@/lib/actions";
import { isSiteAdmin } from "@/lib/admin/roles";
import { APP_SLUGS, type AppSlug } from "@/lib/app-slugs";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";

/** Shown to a caller an access check refused. */
export const ACCESS_DENIED_ERROR = "You don't have permission to do that.";

type AppUser = { id: string; role?: string | null };

/** One lookup per request however many actions and pages ask. Keyed on the
 * id so two users in one request (an admin editing another) never share. */
const grantedApps = cache(async (userId: string): Promise<AppSlug[]> => {
  const rows = await db
    .select({ app: appAccess.app })
    .from(appAccess)
    .where(eq(appAccess.userId, userId));
  return rows.map((row) => row.app);
});

/** The apps `user` may open: every app for a site admin, else their grants,
 * in registry order so menus list them the same way each time. */
export async function appsFor(user: AppUser): Promise<AppSlug[]> {
  if (isSiteAdmin(user.role)) return [...APP_SLUGS];
  const granted = new Set(await grantedApps(user.id));
  return APP_SLUGS.filter((app) => granted.has(app));
}

export async function hasApp(user: AppUser, app: AppSlug): Promise<boolean> {
  return (await appsFor(user)).includes(app);
}

/**
 * Enforces app access, recording a denial in the audit log (never a silent
 * refusal) when the caller lacks the app.
 */
export async function requireApp(
  user: AppUser,
  app: AppSlug,
  action: string,
): Promise<boolean> {
  if (await hasApp(user, app)) return true;

  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId: user.id,
    userId: user.id,
    action: "app.access.denied",
    targetType: "app",
    targetId: app,
    metadata: { app, action, ...(impersonatedBy ? { impersonatedBy } : {}) },
  });
  return false;
}

/**
 * Makes `apps` exactly the set `userId` holds, leaving rows that stay
 * untouched so `granted_by` keeps naming whoever first granted them. The
 * caller has already checked it may do this; this only writes.
 */
export async function replaceUserApps(
  userId: string,
  apps: AppSlug[],
  grantedBy: string,
): Promise<void> {
  const wanted = [...new Set(apps)];
  await db.transaction(async (tx) => {
    const held = await tx
      .select({ app: appAccess.app })
      .from(appAccess)
      .where(eq(appAccess.userId, userId));
    const heldSet = new Set(held.map((row) => row.app));
    const removed = held
      .map((row) => row.app)
      .filter((a) => !wanted.includes(a));
    if (removed.length > 0) {
      await tx
        .delete(appAccess)
        .where(
          and(eq(appAccess.userId, userId), inArray(appAccess.app, removed)),
        );
    }
    const added = wanted.filter((app) => !heldSet.has(app));
    if (added.length > 0) {
      await tx
        .insert(appAccess)
        .values(added.map((app) => ({ userId, app, grantedBy })));
    }
  });
}

/** The apps each of `userIds` has been granted, for the admin list. Site
 * admins appear with no rows; callers show them as holding every app. */
export async function grantedAppsByUser(
  userIds: string[],
): Promise<Map<string, AppSlug[]>> {
  const byUser = new Map<string, AppSlug[]>();
  if (userIds.length === 0) return byUser;
  const rows = await db
    .select({ userId: appAccess.userId, app: appAccess.app })
    .from(appAccess)
    .where(inArray(appAccess.userId, userIds));
  for (const row of rows) {
    byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row.app]);
  }
  return byUser;
}
