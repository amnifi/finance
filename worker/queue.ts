import { Queue } from "bullmq";
import { createRedis } from "@/lib/redis";

/**
 * The maintenance queue.
 *
 * The braces are not decoration: Dragonfly runs with `--lock_on_hashtags` and
 * uses the `{...}` substring to pin every key of this queue to one thread,
 * which is what keeps BullMQ's multi-key scripts atomic there.
 */
export const MAINTENANCE_QUEUE = "{finance-maintenance}";

export type MaintenanceJobName =
  | "retention"
  | "googleValidate"
  | "notify"
  | "embed"
  | "mailPoll"
  | "mailWatch"
  | "settlementRematch";

export const RETENTION_INTERVAL_MS = 5 * 60_000;
/** Fixed time of day, not an interval, so it doesn't drift with worker restarts. */
export const GOOGLE_VALIDATE_CRON = "0 3 * * *";
/** The notification tick; see worker/notify.ts. */
export const NOTIFY_INTERVAL_MS = 60_000;
/** Finance embeddings; see lib/finance/embedding-store.ts. */
export const EMBED_INTERVAL_MS = 2 * 60_000;
/**
 * Automatic mail syncs without a push; see lib/finance/mail-automation.ts.
 * The backstop for a dropped notification, and the only trigger without one.
 */
export const MAIL_POLL_INTERVAL_MS = 15 * 60_000;
/** Gmail watches last a week; this starts, renews and stops them. */
/** Re-matching ticked settlement lines against imported alerts set aside. */
export const SETTLEMENT_REMATCH_INTERVAL_MS = 10 * 60_000;
export const MAIL_WATCH_INTERVAL_MS = 60 * 60_000;

export function createMaintenanceQueue() {
  return new Queue<Record<string, never>, void, MaintenanceJobName>(
    MAINTENANCE_QUEUE,
    {
      connection: createRedis("bullmq"),
      defaultJobOptions: {
        // Enough history to inspect the last few runs, not enough to grow.
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    },
  );
}

/**
 * Schedulers the retired System Manager registered. Their schedules live in
 * Dragonfly, not in code, so they keep firing after the code is gone until
 * something removes them.
 */
const RETIRED_SCHEDULERS = ["sweep", "schedule"] as const;

/**
 * Registers the repeating jobs. Idempotent: every worker replica calls this on
 * boot and BullMQ keeps exactly one scheduler per id.
 */
export async function registerSchedulers(
  queue: ReturnType<typeof createMaintenanceQueue>,
) {
  for (const id of RETIRED_SCHEDULERS) await queue.removeJobScheduler(id);
  await queue.upsertJobScheduler(
    "retention",
    { every: RETENTION_INTERVAL_MS },
    { name: "retention" },
  );
  await queue.upsertJobScheduler(
    "googleValidate",
    { pattern: GOOGLE_VALIDATE_CRON },
    { name: "googleValidate" },
  );
  await queue.upsertJobScheduler(
    "notify",
    { every: NOTIFY_INTERVAL_MS },
    { name: "notify" },
  );
  await queue.upsertJobScheduler(
    "embed",
    { every: EMBED_INTERVAL_MS },
    { name: "embed" },
  );
  await queue.upsertJobScheduler(
    "mailPoll",
    { every: MAIL_POLL_INTERVAL_MS },
    { name: "mailPoll" },
  );
  await queue.upsertJobScheduler(
    "mailWatch",
    { every: MAIL_WATCH_INTERVAL_MS },
    { name: "mailWatch" },
  );
  await queue.upsertJobScheduler(
    "settlementRematch",
    { every: SETTLEMENT_REMATCH_INTERVAL_MS },
    { name: "settlementRematch" },
  );
}
