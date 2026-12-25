import { DelayedError } from "bullmq";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StatementJob } from "@/lib/finance/mail-queue";
import {
  checkSource,
  readStatement,
  StatementLimitError,
} from "@/lib/finance/statement-importer";
import { runStatementJob } from "./statement";

vi.mock("@/lib/finance/statement-importer", async (original) => ({
  ...(await original<typeof import("@/lib/finance/statement-importer")>()),
  checkSource: vi.fn(),
  readStatement: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(checkSource).mockReset();
  vi.mocked(readStatement).mockReset();
});

function job(name: string, data: object, attemptsMade = 0, attempts?: number) {
  return {
    name,
    data: data as StatementJob,
    attemptsMade,
    opts: { attempts },
    moveToDelayed: vi.fn(),
  };
}

describe("runStatementJob", () => {
  it("checks a source", async () => {
    await runStatementJob(
      job("statement-check", { sourceId: "s", since: "2026-01" }),
    );

    expect(checkSource).toHaveBeenCalledWith("s", "2026-01");
    expect(readStatement).not.toHaveBeenCalled();
  });

  it.each([
    [0, 3, false],
    [1, 3, false],
    [2, 3, true],
    [0, undefined, true],
  ])("reads with %i attempts made of %s: last %s", async (made, of, last) => {
    await runStatementJob(
      job("statement-read", { statementId: "x" }, made, of),
    );

    expect(readStatement).toHaveBeenCalledWith("x", { lastAttempt: last });
  });

  it("refuses a job it doesn't know", async () => {
    await expect(runStatementJob(job("sync", {}))).rejects.toThrow("sync");
  });

  it("waits out the AI limit without using up an attempt", async () => {
    vi.mocked(readStatement).mockRejectedValue(new StatementLimitError(60_000));
    const waiting = job("statement-read", { statementId: "x" }, 2, 3);
    const before = Date.now();

    await expect(runStatementJob(waiting, "token")).rejects.toBeInstanceOf(
      DelayedError,
    );

    const [at, token] = waiting.moveToDelayed.mock.calls[0];
    expect(at).toBeGreaterThanOrEqual(before + 60_000);
    expect(token).toBe("token");
  });
});
