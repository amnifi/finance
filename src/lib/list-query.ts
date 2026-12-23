/**
 * Shared helpers for parsing paginated and filtered list pages from
 * `searchParams`.
 */

/** Next's searchParams values can be a string or string[]; callers want one value. */
export function single(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

/** Returns `value` only if it's one of `allowed`, otherwise `undefined` — an
 * unknown/stale value is dropped rather than trusted. */
export function parseEnum<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  return (allowed as readonly string[]).includes(value ?? "")
    ? (value as T)
    : undefined;
}

/** Clamps a requested page number into `[1, totalPages]`, defaulting to 1 for
 * anything missing, non-numeric, or out of range. */
export function clampPage(requested: string | undefined, totalPages: number) {
  const parsed = Number.parseInt(requested ?? "1", 10);
  const page = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  return Math.min(totalPages, page);
}
