import { describe, expect, it } from "vitest";
import { toWallClock } from "./model";
import {
  amountUnit,
  billLabel,
  coveredBills,
  cycleTitle,
  heroFigures,
  lineKind,
  lineState,
  nothingDue,
  type SheetItem,
  transferTargets,
  varianceNote,
} from "./settlement-sheet";

const item = (extra: Partial<SheetItem> = {}): SheetItem => ({
  section: "bills",
  type: "transaction",
  sendLater: false,
  amount: 10000,
  countInTotal: true,
  transactionId: null,
  matchedAt: null,
  doneAt: null,
  sentAt: null,
  ...extra,
});

describe("lineKind", () => {
  it("files card bills, fixed bills and family money apart", () => {
    expect(lineKind({ type: "bill_settlement", sendLater: false })).toBe(
      "card",
    );
    expect(lineKind({ type: "transaction", sendLater: false })).toBe("fixed");
    expect(lineKind({ type: "transfer", sendLater: false })).toBe("fixed");
    expect(lineKind({ type: "transfer", sendLater: true })).toBe("send");
  });
});

describe("lineState", () => {
  it("names the five states", () => {
    const none = { transactionId: null, matchedAt: null, doneAt: null };
    expect(lineState(none, false)).toBe("planned");
    expect(lineState(none, true)).toBe("suggested");
    expect(
      lineState({ ...none, transactionId: "t", matchedAt: new Date() }, false),
    ).toBe("matched");
    expect(lineState({ ...none, transactionId: "t" }, true)).toBe("waiting");
    expect(lineState({ ...none, doneAt: new Date() }, true)).toBe("done");
  });
});

describe("lineState with a wait", () => {
  const ticked = { transactionId: "t", matchedAt: null, doneAt: null };
  const now = new Date("2026-12-12T10:00:00Z");
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000);

  it("stops waiting for the alert after three days", () => {
    expect(lineState(ticked, false, { paidAt: days(2), now })).toBe("waiting");
    expect(lineState(ticked, false, { paidAt: days(3.5), now })).toBe(
      "noalert",
    );
  });

  it("leaves matched and unpaid lines alone", () => {
    const matched = { ...ticked, matchedAt: days(1) };
    expect(lineState(matched, false, { paidAt: days(9), now })).toBe("matched");
    const none = { transactionId: null, matchedAt: null, doneAt: null };
    expect(lineState(none, false, { paidAt: null, now })).toBe("planned");
  });
});

describe("billLabel", () => {
  const month = (d: Date) => toWallClock(d).slice(0, 7);
  it("names the bill from the statement date, not the sheet month", () => {
    // Statement 29 Nov, paid 30 Nov, on the November sheet opening December.
    expect(
      billLabel(
        "2026-11-29",
        new Date("2026-11-30T09:00:00Z"),
        "2026-12",
        month,
      ),
    ).toBe("Nov bill · Paid Nov");
    expect(billLabel("2026-11-29", null, "2026-12", month)).toBe(
      "Nov bill · Settled in Dec",
    );
    expect(
      billLabel(
        "2026-11-29",
        new Date("2026-12-02T09:00:00Z"),
        "2026-12",
        month,
      ),
    ).toBe("Nov bill · Paid Dec");
  });
});

describe("heroFigures", () => {
  it("keeps settled bills, set aside and what is left apart", () => {
    const f = heroFigures([
      item({ amount: 100, transactionId: "a" }),
      item({ amount: 200 }),
      item({ amount: 400, doneAt: new Date() }),
      item({
        amount: 1000,
        sendLater: true,
        type: "transfer",
        transactionId: "s",
      }),
      item({ amount: 2000, sendLater: true, type: "transfer" }),
      item({
        amount: 4000,
        sendLater: true,
        type: "transfer",
        transactionId: "s2",
        sentAt: new Date(),
      }),
      item({ section: "budget", amount: 99999 }),
      item({ amount: 7, countInTotal: false }),
    ]);
    expect(f).toMatchObject({
      settled: 500,
      leftToSettle: 200,
      leftCount: 1,
      settledCount: 2,
      settleCount: 3,
      setAside: 5000,
      toSend: 1000,
      toSendCount: 1,
      toSetAside: 2000,
      total: 7700,
    });
  });
});

describe("titles and notes", () => {
  it("titles the cycle by the month settled and the month opened", () => {
    expect(cycleTitle("2026-11", "2026-12")).toBe("Nov → Dec Settlement");
  });

  it("words the variance calmly, in either direction", () => {
    const money = (n: number) => `₹${n / 100}`;
    expect(varianceNote(100000, 100172, money)).toBe(
      "Billed ₹1000 · +₹1.72 over",
    );
    expect(varianceNote(100000, 99000, money)).toBe("Billed ₹1000 · ₹10 short");
    expect(varianceNote(100000, 100000, money)).toBeNull();
    expect(varianceNote(null, 5, money)).toBeNull();
  });
});

describe("coveredBills", () => {
  // The Mastercard is paid to; the RuPay partner shares its limit and bill.
  const pool = new Map([
    ["mc", "mc"],
    ["rupay", "mc"],
  ]);
  it("counts a line to either pooled card as covering the one bill", () => {
    for (const target of ["mc", "rupay"]) {
      const covered = coveredBills(
        [{ type: "bill_settlement", targetAccountId: target }],
        pool,
      );
      expect(covered.has("mc")).toBe(true);
      expect(covered.has("rupay")).toBe(false);
    }
  });

  it("ignores lines that are not card bills", () => {
    expect(
      coveredBills([{ type: "transfer", targetAccountId: "mc" }], pool).size,
    ).toBe(0);
  });
});

describe("transfer targets and amount units", () => {
  it("offers loans and every non-card account as a transfer target", () => {
    const accounts = [
      { id: "a", type: "savings" },
      { id: "b", type: "loan" },
      { id: "c", type: "credit_card" },
      { id: "d", type: "cash" },
    ];
    expect(transferTargets(accounts).map((a) => a.id)).toEqual(["a", "b", "d"]);
  });

  it("labels a rupee amount with ₹ and a foreign one with its code", () => {
    expect(amountUnit("INR")).toBe("₹");
    expect(amountUnit("USD")).toBe("USD");
  });
});

describe("a card with nothing owed", () => {
  it("is not counted as left to settle or as a line to settle", () => {
    const owing = item({ type: "bill_settlement", amount: 4000 });
    const nothing = item({ type: "bill_settlement", amount: null });
    expect(nothingDue(nothing)).toBe(true);
    expect(nothingDue(owing)).toBe(false);
    expect(nothingDue(item({ type: "transaction", amount: null }))).toBe(false);
    const f = heroFigures([owing, nothing]);
    expect(f.leftCount).toBe(1);
    expect(f.settleCount).toBe(1);
    expect(f.leftToSettle).toBe(4000);
  });
});
