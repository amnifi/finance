/**
 * The apps a user can be granted. A plain module with no imports so the
 * schema, drizzle-kit and client components can all read it without pulling
 * in the database or the icon set.
 */
export const APP_SLUGS = ["finance"] as const;

export type AppSlug = (typeof APP_SLUGS)[number];

export function isAppSlug(value: string): value is AppSlug {
  return (APP_SLUGS as readonly string[]).includes(value);
}
