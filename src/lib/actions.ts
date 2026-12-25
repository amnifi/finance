import { AsyncLocalStorage } from "node:async_hooks";
import { headers } from "next/headers";
import { cache } from "react";
import { auth } from "@/lib/auth";

/** Shared server-action result shape: dedupes the identical type that used to
 * live in `profile/actions.ts` and elsewhere. */
export type ActionResult<T = undefined> =
  | ({ ok: true } & (T extends undefined ? { data?: never } : { data: T }))
  | { ok: false; error: string };

type SessionUser = NonNullable<
  Awaited<ReturnType<typeof auth.api.getSession>>
>["user"];

/**
 * A caller proven some other way than a session cookie: the MCP endpoint
 * verifies an OAuth access token, then runs server actions inside `actAs`
 * so they gate, audit and attribute the change exactly as for a signed-in
 * person.
 */
const actingUser = new AsyncLocalStorage<SessionUser>();

export function actAs<T>(user: SessionUser, run: () => T): T {
  return actingUser.run(user, run);
}

/** The user an MCP call is acting as, or null outside `actAs`. Lets checks
 * that cannot call `requireUser` (they must not throw) honour the same
 * identity. */
export function actingAsUser() {
  return actingUser.getStore() ?? null;
}

/** One session lookup per request, shared by `requireUser` and
 * `impersonatorId` so an audit entry costs no extra query. */
const currentSession = cache(async () =>
  auth.api.getSession({ headers: await headers() }),
);

/**
 * Who to link analytics to: the signed-in person's random id, or null. Not
 * while an admin is impersonating them, whose visits aren't theirs.
 */
export async function analyticsPersonId(): Promise<string | null> {
  try {
    const current = await currentSession();
    return current && !current.session.impersonatedBy ? current.user.id : null;
  } catch {
    return null; // Analytics never breaks a page.
  }
}

/** Throws when there is no session — every server action needs a caller. */
export async function requireUser() {
  const acting = actingUser.getStore();
  if (acting) return acting;
  const session = await currentSession();
  if (!session?.user) throw new Error("Not authenticated");
  return session.user;
}

/**
 * The admin behind the current request when it runs in an impersonated
 * session, else null. Audit entries carry it so a change made while
 * impersonating is attributable to the admin, not just to the user whose
 * identity was borrowed. Never throws: an audit must not fail the action.
 */
export async function impersonatorId(): Promise<string | null> {
  if (actingUser.getStore()) return null;
  try {
    return (await currentSession())?.session.impersonatedBy ?? null;
  } catch {
    return null;
  }
}
