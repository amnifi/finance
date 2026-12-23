import IORedis from "ioredis";

export type RedisPurpose = "publisher" | "subscriber" | "bullmq" | "commands";

/**
 * Opens one connection to Dragonfly.
 *
 * Each purpose needs its own connection: a subscribed connection can issue no
 * other command, and BullMQ requires `maxRetriesPerRequest: null` so a worker
 * blocks through an outage rather than failing its next command. Callers cache
 * the result; nothing here is pooled.
 *
 * Node-only. Never import from a client component or an edge runtime.
 */
export function createRedis(purpose: RedisPurpose) {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error("REDIS_URL is not set");

  return new IORedis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    connectionName: `finance-${purpose}`,
  });
}

export type Redis = ReturnType<typeof createRedis>;
