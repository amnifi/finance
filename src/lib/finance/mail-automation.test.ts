import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FinanceMailbox } from "@/lib/db/schema/finance";
import { emptySyncStats, holdReason, runQueries } from "./mail-automation";
import { importMail } from "./mail-importer";

const at = (iso: string) => new Date(iso);

const row = {
  id: "t1",
  status: "needs_review" as const,
  currency: "INR",
  accountId: "a1",
  direction: "debit" as const,
  amount: 125_050,
  occurredAt: at("2026-10-10T09:00:00Z"),
};

describe("holdReason", () => {
  it("confirms a lone rupee row on a known account", () => {
    expect(holdReason(row, [row])).toBeNull();
  });

  it("holds rows the review step still has to settle", () => {
    expect(holdReason({ ...row, currency: "USD" }, [])).toBe("in USD");
    expect(holdReason({ ...row, accountId: null }, [])).toBe("no account");
    expect(holdReason({ ...row, status: "confirmed" }, [])).toBe(
      "not waiting for review",
    );
  });

  it("holds a row that may be the same payment as another", () => {
    const twin = { ...row, id: "t2", occurredAt: at("2026-10-10T20:00:00Z") };
    expect(holdReason(row, [row, twin])).toBe(
      "may duplicate another transaction",
    );
  });

  it("ignores rows that cannot be the same payment", () => {
    const others = [
      { ...row, id: "t2", status: "ignored" as const },
      { ...row, id: "t3", direction: "credit" as const },
      { ...row, id: "t4", accountId: "a2" },
      { ...row, id: "t5", amount: 125_000 },
      { ...row, id: "t6", occurredAt: at("2026-10-12T09:00:00Z") },
    ];
    expect(holdReason(row, [row, ...others])).toBeNull();
  });
});

vi.mock("./mail-importer", () => ({ importMail: vi.fn() }));

describe("runQueries", () => {
  const mailbox = { id: "mb1", userId: "u1" } as FinanceMailbox;
  const query = (id: string) => ({
    id,
    name: id,
    gmailQuery: id,
    autoConfirm: false,
    senders: [],
  });
  const run = (more: boolean, error: string | null = null) => ({
    scanned: 30,
    imported: 30,
    skipped: 0,
    failed: 0,
    alreadyRead: 5,
    more,
    transactionIds: ["t1"],
    verifiedSenders: {},
    error,
  });
  const stats = emptySyncStats;

  beforeEach(() => vi.mocked(importMail).mockReset());

  it("finishes when every query has read all its matches", async () => {
    vi.mocked(importMail)
      .mockResolvedValueOnce(run(true))
      .mockResolvedValueOnce(run(false))
      .mockResolvedValueOnce(run(false));
    const totals = stats();
    expect(await runQueries(mailbox, [query("a"), query("b")], totals)).toBe(
      true,
    );
    expect(importMail).toHaveBeenCalledTimes(3);
    expect(totals.imported).toBe(90);
  });

  it("logs what each query did, counting already-read mail once", async () => {
    vi.mocked(importMail)
      .mockResolvedValueOnce(run(true))
      .mockResolvedValueOnce(run(false))
      .mockResolvedValueOnce(run(false));
    const totals = stats();
    await runQueries(mailbox, [query("a"), query("b")], totals);
    expect(totals.queries).toEqual([
      expect.objectContaining({ queryId: "a", imported: 60, alreadyRead: 5 }),
      expect.objectContaining({ queryId: "b", imported: 30, alreadyRead: 5 }),
    ]);
    expect(totals.transactionIds).toHaveLength(3);
  });

  it("is unfinished when a query still has more after its last run", async () => {
    vi.mocked(importMail).mockResolvedValue(run(true));
    const result = await runQueries(
      mailbox,
      [query("busy"), query("quiet")],
      stats(),
    );
    expect(result).toBe(false);
    // The busy query used its three runs; the other one still ran.
    expect(importMail).toHaveBeenCalledTimes(6);
  });

  it("stops everything when the AI model stops a run", async () => {
    vi.mocked(importMail).mockResolvedValue(run(true, "AI is down"));
    const totals = stats();
    expect(await runQueries(mailbox, [query("a"), query("b")], totals)).toBe(
      false,
    );
    expect(importMail).toHaveBeenCalledTimes(1);
    expect(totals.error).toBe("AI is down");
  });
});
