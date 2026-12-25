import { Queue } from "bullmq";
import { createRedis } from "@/lib/redis";
import { forgetEndpoint } from "@/lib/site-settings";

/**
 * Deletes a person's analytics when their account goes. Jobs on a queue of
 * their own, run by the worker, so an analytics server that is down for a
 * while neither blocks the deletion nor gets out of it.
 */
export const ANALYTICS_QUEUE = "{finance-analytics}";

export type ForgetJob = { userId: string };

const MINUTE = 60_000;
/**
 * Twice: soon, and a day later for what a page still open on another device
 * sent in the meantime.
 */
const DELAYS = [MINUTE, 24 * 60 * MINUTE];

const globalForQueue = globalThis as unknown as {
  analyticsQueue?: Queue<ForgetJob>;
};

export function analyticsQueue() {
  globalForQueue.analyticsQueue ??= new Queue<ForgetJob>(ANALYTICS_QUEUE, {
    connection: createRedis("bullmq"),
    defaultJobOptions: {
      // Doubling from a minute, 15 tries span 11 days: well inside the 30
      // the privacy policy promises.
      attempts: 15,
      backoff: { type: "exponential", delay: MINUTE },
      // A job holds a deleted person's id, so it doesn't outlive its use.
      removeOnComplete: true,
      removeOnFail: { age: 14 * 24 * 3600 },
    },
  });
  return globalForQueue.analyticsQueue;
}

/** Asks the analytics server to delete one person's data; throws if it won't. */
export async function sendForget(
  userId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const endpoint = forgetEndpoint(env);
  if (!endpoint) return;
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${endpoint.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ site: endpoint.site, id: userId }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Analytics deletion answered ${response.status}`);
  }
}

/**
 * For the account deletion hook. Returns at once and never throws: the
 * account is already gone, and Redis being down must not hang the request.
 */
export function forgetAnalytics(userId: string): void {
  if (!forgetEndpoint(process.env)) return;
  const work = async () => {
    if (!process.env.REDIS_URL) return sendForget(userId);
    await analyticsQueue().addBulk(
      DELAYS.map((delay) => ({
        name: "forget",
        data: { userId },
        opts: { delay },
      })),
    );
  };
  work().catch((error) =>
    console.error("[analytics] couldn't delete a person's data", error),
  );
}
