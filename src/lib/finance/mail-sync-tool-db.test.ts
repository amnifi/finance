import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { financeTransactions } from "@/lib/db/schema/finance";
import { newFinanceTransactionId } from "@/lib/ids";
import { runTool } from "./assistant-tools";
import { mailSyncSummary, recordSyncRun } from "./mail-sync-log";

// The tools import the server actions, which import the auth server; none
// of these tests reaches a session.
vi.mock("@/lib/auth", () => ({ auth: {} }));

async function seedUser() {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` });
  return id;
}

async function seedTransaction(userId: string, description: string) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId,
    direction: "debit",
    amount: 125050,
    occurredAt: new Date("2026-10-10T06:30:00Z"),
    description,
    counterparty: "Swiggy",
    status: "needs_review",
    source: "gmail",
  });
  return id;
}

function run(userId: string, transactionIds: string[], outcome = "ok") {
  return recordSyncRun({
    userId,
    mailboxId: null,
    mailboxEmail: "alerts@example.com",
    trigger: "push",
    outcome,
    imported: transactionIds.length,
    transactionIds,
    startedAt: new Date(),
  });
}

describe("list_mail_sync_runs", () => {
  it("says what each run imported, not just the ids", async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    const kept = await seedTransaction(owner, "Food order");
    // Another owner's id, as a forged or stale log entry would carry: it
    // must not leak, so it reads as gone.
    const foreign = await seedTransaction(stranger, "Not yours");
    const removed = newFinanceTransactionId();
    await run(owner, [kept, removed, foreign]);

    const result = await runTool("list_mail_sync_runs", {}, { ownerId: owner });
    expect(result.error).toBe(false);
    const { runs } = JSON.parse(result.content);
    expect(runs).toHaveLength(1);
    expect(runs[0].transactions).toEqual([
      {
        id: kept,
        at: "2026-10-10T12:00",
        type: "transaction",
        direction: "debit",
        amount: 1250.5,
        currency: "INR",
        description: "Food order",
        payee: "Swiggy",
        account: null,
        accountId: null,
        status: "needs_review",
      },
      { id: removed, deleted: true },
      { id: foreign, deleted: true },
    ]);
  });
});

describe("mailSyncSummary", () => {
  it("totals the owner's runs and counts the troubled ones", async () => {
    const owner = await seedUser();
    await run(owner, ["a", "b"]);
    await run(owner, ["c"], "partial");
    await run(await seedUser(), ["d", "e", "f"]);

    const summary = await mailSyncSummary(owner);
    expect(summary).toMatchObject({ runs: 2, imported: 3, troubled: 1 });
    expect(summary.lastRunAt).toBeInstanceOf(Date);
  });

  it("is empty for an owner with no runs", async () => {
    expect(await mailSyncSummary(await seedUser())).toEqual({
      runs: 0,
      imported: 0,
      confirmed: 0,
      failed: 0,
      troubled: 0,
      lastRunAt: null,
    });
  });
});
