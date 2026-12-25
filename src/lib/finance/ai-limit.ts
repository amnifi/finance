import { consumeRateLimit, rateLimitWait } from "@/lib/rate-limit";

/**
 * How much one person may use the install's AI provider and search server in
 * an hour. The site admin pays for both, and the MCP endpoint lets a script
 * ask as fast as it likes. Set well above what using the app by hand needs;
 * the assistant's own messages are counted in `assistant-actions.ts`.
 */
export const AI_LIMITS = {
  /** A button or tool that asks the model: categorise, review, summaries. */
  action: 60,
  /** Requests reading imported mail, each up to `AI_MAIL_BATCH` emails. */
  mailBatch: 120,
  /** Requests reading a statement, each a chunk of its lines. */
  statement: 120,
  /** Searches turned into a vector; over it, search matches words only. */
  search: 300,
  /** `web_search` over MCP. */
  webSearch: 60,
} as const;

const WINDOW_SECONDS = 3600;

const keyFor = (kind: keyof typeof AI_LIMITS, userId: string) =>
  `finance-ai-${kind}:${userId}`;

/** Ms until a used-up share is back, 0 when it isn't used up. */
export async function aiLimitWait(
  kind: keyof typeof AI_LIMITS,
  userId: string,
): Promise<number> {
  return rateLimitWait(keyFor(kind, userId), AI_LIMITS[kind], WINDOW_SECONDS);
}

/** Counts one use; a message for the person once the hour's share is gone. */
export async function aiLimitReached(
  kind: keyof typeof AI_LIMITS,
  userId: string,
): Promise<string | null> {
  const limit = await consumeRateLimit(
    keyFor(kind, userId),
    AI_LIMITS[kind],
    WINDOW_SECONDS,
  );
  return limit.allowed
    ? null
    : `The hourly limit for this is used up. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} min.`;
}
