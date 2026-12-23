/**
 * Site administration, as opposed to the family roles in
 * `src/lib/family/`. A site admin is whoever carries the `admin` role
 * on `user.role` — the column the better-auth `admin` plugin owns and checks
 * on every `/admin/*` endpoint. This module only decides who may *see* the
 * dashboard; the plugin re-checks every mutation server-side, so a forged
 * request never gets through on the strength of this check alone.
 */
import type { Session, User } from "better-auth";
import { headers } from "next/headers";
import { actingAsUser } from "@/lib/actions";
import { isSiteAdmin } from "@/lib/admin/roles";
import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";

export { isSiteAdmin, SITE_ADMIN_ROLE } from "@/lib/admin/roles";

export type SiteAdminSession = { session: Session; user: User };

/** For pages: the session when the caller is a site admin, else null. */
export async function getSiteAdminSession(): Promise<SiteAdminSession | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;
  return isSiteAdmin(session.user.role) ? (session as SiteAdminSession) : null;
}

/**
 * For server actions: the acting admin, or null after recording the denial.
 * A refusal is audited, never silent.
 */
export async function requireSiteAdmin(action: string): Promise<User | null> {
  // An MCP call has no cookie; `actAs` names the token's user instead.
  const caller =
    actingAsUser() ??
    (await auth.api.getSession({ headers: await headers() }))?.user;
  if (!caller) return null;
  if (isSiteAdmin(caller.role)) return caller;

  await recordAudit({
    actorType: "user",
    actorId: caller.id,
    userId: caller.id,
    action: "admin.access.denied",
    targetType: "site",
    targetId: "admin",
    metadata: { action, actualRole: caller.role ?? null },
  });
  return null;
}

/** Shown to a caller `requireSiteAdmin` refused. */
export const ADMIN_DENIED_ERROR = "You don't have permission to do that.";
