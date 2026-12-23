/**
 * Site-admin role helpers with no server-only imports, so client components
 * (the sidebar, for one) can decide what to render without pulling the auth
 * instance and the database into the browser bundle. The checks that matter
 * live in `guard.ts` and in better-auth's own `/admin/*` endpoints.
 */
export const SITE_ADMIN_ROLE = "admin";

/** `user.role` holds one role or a comma-separated list (better-auth joins
 * arrays that way), so a plain equality check would miss `"admin,user"`. */
export function isSiteAdmin(role?: string | null): boolean {
  return (role ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .includes(SITE_ADMIN_ROLE);
}
