import { describe, expect, it } from "vitest";
import { pairKey } from "./embeddings";
import {
  duplicateKey,
  findDuplicates,
  findFlags,
  loosePairs,
  mergeAiReview,
  type ReviewRow,
  reviewByRules,
} from "./review";

const NOW = new Date("2026-10-06T12:00:00Z");
const SINCE = new Date("2026-07-01T00:00:00Z");
let seq = 0;

function row(over: Partial<ReviewRow> = {}): ReviewRow {
  seq += 1;
  return {
    id: `ftx_${seq}`,
    accountId: "acc_1",
    accountName: "Savings",
    categoryId: null,
    type: "transaction",
    direction: "debit",
    amount: 500_00,
    occurredAt: new Date("2026-10-01T06:00:00Z"),
    description: "UPI to Swiggy",
    counterparty: "Swiggy",
    reference: null,
    source: "gmail",
    status: "confirmed",
    createdAt: new Date("2026-10-01T06:05:00Z"),
    ...over,
  };
}

const at = (iso: string) => new Date(iso);

describe("findDuplicates", () => {
  it("groups the same payee and amount within three days", () => {
    const a = row({ status: "needs_review" });
    const b = row({ occurredAt: at("2026-10-02T18:30:00Z") });
    const [group] = findDuplicates([a, b], SINCE);
    expect(group.rows.map((r) => r.id)).toEqual([a.id, b.id]);
    expect(group.strict).toBe(true);
    // The confirmed copy is the one to keep.
    expect(group.keepId).toBe(b.id);
    expect(group.key).toBe(duplicateKey([b.id, a.id]));
  });

  it("leaves apart rows on other accounts, amounts or days", () => {
    const a = row();
    expect(
      findDuplicates(
        [
          a,
          row({ accountId: "acc_2" }),
          row({ amount: 501_00 }),
          row({ direction: "credit" }),
          row({ occurredAt: at("2026-10-05T07:00:00Z") }),
        ],
        SINCE,
      ),
    ).toEqual([]);
  });

  it("trusts two different bank references as two payments", () => {
    expect(
      findDuplicates(
        [row({ reference: "111" }), row({ reference: "222" })],
        SINCE,
      ),
    ).toEqual([]);
  });

  it("calls different payees loose, unless one was typed beside an email", () => {
    const [loose] = findDuplicates(
      [
        row({ counterparty: "Vel Traders" }),
        row({ counterparty: "Raja Shop" }),
      ],
      SINCE,
    );
    expect(loose.strict).toBe(false);
    const [typed] = findDuplicates(
      [
        row({ counterparty: null, description: "Toing", source: "manual" }),
        row({ counterparty: "Instamart" }),
      ],
      SINCE,
    );
    expect(typed.strict).toBe(true);
  });

  it("calls two spellings strict when their embeddings read as one payee", () => {
    const a = row({ counterparty: "BUNDL TECHNOLOGIES" });
    const b = row({ counterparty: "Swiggy" });
    expect(loosePairs([a, b], NOW)).toEqual([[a.id, b.id]]);
    const [group] = findDuplicates(
      [a, b],
      SINCE,
      new Set([pairKey(b.id, a.id)]),
    );
    expect(group.strict).toBe(true);
  });

  it("skips ignored rows and rows before the window", () => {
    expect(findDuplicates([row(), row({ status: "ignored" })], SINCE)).toEqual(
      [],
    );
    expect(
      findDuplicates(
        [
          row({ occurredAt: at("2026-05-01T06:00:00Z") }),
          row({ occurredAt: at("2026-05-01T07:00:00Z") }),
        ],
        SINCE,
      ),
    ).toEqual([]);
  });
});

describe("findFlags", () => {
  const history = [10, 20, 30].map((day) =>
    row({
      amount: 400_00,
      occurredAt: at(`2026-08-${day}T06:00:00Z`),
    }),
  );

  it("flags an amount far above the payee's usual", () => {
    const big = row({ amount: 2500_00 });
    const [flag] = findFlags([...history, big], SINCE);
    expect(flag.row.id).toBe(big.id);
    expect(flag.signals.map((s) => s.code)).toEqual(["unusual_amount"]);
    expect(flag.level).toBe("high");
  });

  it("leaves the usual amount alone", () => {
    expect(findFlags([...history, row({ amount: 450_00 })], SINCE)).toEqual([]);
  });

  it("flags a large first payment to someone new, once there is history", () => {
    const fresh = row({
      counterparty: "New Person",
      amount: 20_000_00,
      occurredAt: at("2026-10-20T06:00:00Z"),
    });
    expect(findFlags([fresh], SINCE)).toEqual([]);
    const flags = findFlags([...history, fresh], SINCE);
    expect(flags.map((f) => f.signals[0].code)).toEqual(["new_payee"]);
    expect(flags[0].level).toBe("medium");
  });

  it("flags a run of charges from one payee within an hour, once", () => {
    const burst = [10, 25, 40, 55].map((m, i) =>
      row({
        amount: (100 + i) * 100,
        occurredAt: at(`2026-10-01T06:${m}:00Z`),
      }),
    );
    const flags = findFlags(burst, SINCE);
    expect(flags.map((f) => f.row.id)).toEqual([burst[2].id]);
    expect(flags[0].signals[0].code).toBe("burst");
    // A day of separate orders, or rows typed by hand, is normal.
    expect(
      findFlags(
        [1, 3, 5].map((h) =>
          row({ occurredAt: at(`2026-10-01T0${h}:00:00Z`) }),
        ),
        SINCE,
      ),
    ).toEqual([]);
    expect(
      findFlags(
        [1, 2, 3].map(() => row({ source: "manual" })),
        SINCE,
      ),
    ).toEqual([]);
  });

  it("flags fees and foreign charges, never credits", () => {
    const flags = findFlags(
      [
        row({ description: "Late payment fee", counterparty: null }),
        row({ description: "AMAZON WEB SERVICES USD", counterparty: null }),
        row({ direction: "credit", amount: 99_000_00, counterparty: "X" }),
      ],
      SINCE,
    );
    expect(flags.map((f) => f.signals[0].code)).toEqual(["fee", "foreign"]);
  });
});

describe("reviewByRules and mergeAiReview", () => {
  const a = row({ counterparty: "Vel Traders" });
  const b = row({ counterparty: "Raja Shop" });
  const rows = [a, b];

  it("hides loose groups without the AI, and dismissed findings always", () => {
    expect(reviewByRules(rows, NOW, new Set()).duplicates).toEqual([]);
    const loose = reviewByRules(rows, NOW, new Set(), { loose: true });
    expect(loose.duplicates).toHaveLength(1);
    const dismissed = new Set([loose.duplicates[0].key]);
    expect(
      reviewByRules(rows, NOW, dismissed, { loose: true }).duplicates,
    ).toEqual([]);
  });

  it("keeps a loose group only when the AI calls it a duplicate", () => {
    const base = reviewByRules(rows, NOW, new Set(), { loose: true });
    const key = base.duplicates[0].key;
    const merged = (duplicate: boolean) =>
      mergeAiReview(
        base,
        {
          duplicates: new Map([[key, { duplicate, reason: "r" }]]),
          flags: new Map(),
        },
        rows,
        new Set(),
      ).duplicates;
    expect(merged(false)).toEqual([]);
    expect(merged(true)[0].ai).toEqual({ duplicate: true, reason: "r" });
  });

  it("adds the AI's own flags, but not dismissed or small medium ones", () => {
    const small = row({ counterparty: "Zepto", amount: 483_00 });
    const all = [...rows, small];
    const base = reviewByRules(all, NOW, new Set());
    const answer = {
      duplicates: new Map(),
      flags: new Map([
        [a.id, { level: "high" as const, reason: "Odd payee" }],
        [b.id, { level: "medium" as const, reason: "Hmm" }],
        [small.id, { level: "medium" as const, reason: "New payee" }],
        ["ftx_unknown", { level: "high" as const, reason: "?" }],
      ]),
    };
    const { flags } = mergeAiReview(
      base,
      answer,
      all,
      new Set([`flag:${b.id}`]),
    );
    expect(flags.map((f) => [f.row.id, f.level, f.aiReason])).toEqual([
      [a.id, "high", "Odd payee"],
    ]);
  });
});
