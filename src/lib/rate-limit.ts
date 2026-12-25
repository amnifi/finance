import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  /** Seconds until the current window rolls over. */
  retryAfterSeconds: number;
};

/**
 * Fixed-window counter kept in Postgres.
 *
 * Deliberately not an in-process map: the web tier is horizontally scaled, and
 * a per-replica map silently multiplies every limit by the replica count. The
 * upsert is a single statement, so two concurrent requests cannot both read a
 * stale count.
 */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const windowMs = windowSeconds * 1000;
  const windowStart = new Date(Math.floor(Date.now() / windowMs) * windowMs);

  const rows = await db.execute<{ count: number }>(sql`
    INSERT INTO rate_limit_counters (key, window_start, count)
    VALUES (${key}, ${windowStart.toISOString()}, 1)
    ON CONFLICT (key, window_start)
      DO UPDATE SET count = rate_limit_counters.count + 1
    RETURNING count
  `);

  const count = Number(rows.rows[0]?.count ?? limit + 1);
  const resetAt = windowStart.getTime() + windowMs;

  return {
    allowed: count <= limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)),
  };
}

/**
 * How long until a used-up window rolls over, in ms; 0 when nothing has been
 * refused in it. Counts nothing.
 */
export async function rateLimitWait(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<number> {
  const windowMs = windowSeconds * 1000;
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs;
  const rows = await db.execute<{ count: number }>(sql`
    SELECT count FROM rate_limit_counters
    WHERE key = ${key}
      AND window_start = ${new Date(windowStart).toISOString()}
  `);
  return Number(rows.rows[0]?.count ?? 0) > limit
    ? Math.max(1000, windowStart + windowMs - Date.now())
    : 0;
}

/** Called by the worker; windows older than an hour can never be consulted. */
export async function pruneRateLimitCounters() {
  const result = await db.execute(sql`
    DELETE FROM rate_limit_counters
    WHERE window_start < now() - interval '1 hour'
  `);
  return result.rowCount ?? 0;
}

export function rateLimitResponse(result: RateLimitResult) {
  return Response.json(
    { error: "rate_limited", retryAfterSeconds: result.retryAfterSeconds },
    {
      status: 429,
      headers: { "retry-after": String(result.retryAfterSeconds) },
    },
  );
}
