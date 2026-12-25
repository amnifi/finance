import { afterAll, describe, expect, it } from "vitest";
import {
  closeMailQueue,
  ENQUEUE,
  enqueueMailSync,
  enqueueStatementCheck,
  enqueueStatementRead,
} from "./mail-queue";

// Nothing listens on port 1: Redis is down.
process.env.REDIS_URL = "redis://127.0.0.1:1";
ENQUEUE.timeoutMs = 200;

afterAll(async () => {
  // Closing waits for a connection that never comes.
  await Promise.race([
    closeMailQueue().catch(() => {}),
    new Promise((done) => setTimeout(done, 500)),
  ]);
});

describe("enqueueing while Redis is down", () => {
  it.each([
    ["a mail sync", () => enqueueMailSync(["mailbox"], "push")],
    ["a statement check", () => enqueueStatementCheck("source", null)],
    ["a statement read", () => enqueueStatementRead("statement")],
  ])(
    "fails instead of hanging for %s",
    async (_name, enqueue) => {
      await expect(enqueue()).rejects.toThrow("queue didn't answer");
    },
    3_000,
  );
});
