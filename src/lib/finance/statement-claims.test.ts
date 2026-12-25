import { describe, expect, it } from "vitest";
import {
  type Claim,
  compare,
  type Holder,
  openSides,
} from "./statement-claims";
import type { BookRow } from "./statement-match";
import type { StatementLine } from "./statement-types";

// Cards A and B share a bill; the statement is A's. "bank" is outside it.
const POOL = ["A", "B"];
const DAY = "2026-12-03";
const OTHER = "2026-12-04";

const book = (extra: Partial<BookRow> = {}): BookRow => ({
  id: "t",
  accountId: "A",
  settledAccountId: null,
  direction: "debit",
  amount: 100,
  currency: "INR",
  originalCurrency: null,
  day: DAY,
  reference: null,
  status: "confirmed",
  balanceCheck: false,
  mergedInto: null,
  ...extra,
});
const transfer = book({ settledAccountId: "B" });
const claim = (direction: Claim["direction"]): Claim => ({
  transactionId: "t",
  direction,
});
const hold = (
  direction: Claim["direction"],
  day = DAY,
  accountId = "A",
): Holder => ({ ...claim(direction), lineId: "l", accountId, day });

describe("the sides a line may take", () => {
  it.each<[string, BookRow, Claim[], Holder[], string]>([
    ["an ordinary row, free", book(), [], [], "debit"],
    ["held the same day", book(), [], [hold("debit")], "debit shared"],
    ["held another day", book(), [], [hold("debit", OTHER)], ""],
    ["held by this statement", book(), [claim("debit")], [], ""],
    ["one side, claimed as the other", book(), [claim("credit")], [], ""],
    [
      "held by a sibling, on this card",
      book(),
      [],
      [hold("debit", DAY, "B")],
      "debit",
    ],
    [
      "held by a sibling, on its card",
      book({ accountId: "B" }),
      [],
      [hold("debit", DAY, "B")],
      "",
    ],
    [
      "a payment from outside the bill",
      book({ accountId: "bank", settledAccountId: "A" }),
      [],
      [],
      "credit",
    ],
    ["a transfer, free", transfer, [], [], "debit,credit"],
    [
      "its debit held the same day",
      transfer,
      [],
      [hold("debit")],
      "debit shared,credit",
    ],
    [
      "its debit held another day",
      transfer,
      [],
      [hold("debit", OTHER)],
      "credit",
    ],
    [
      "its credit held the same day",
      transfer,
      [],
      [hold("credit")],
      "debit,credit shared",
    ],
    [
      "its credit held another day",
      transfer,
      [],
      [hold("credit", OTHER)],
      "debit",
    ],
    [
      "its debit held by this statement",
      transfer,
      [claim("debit")],
      [],
      "credit",
    ],
    [
      "its credit held by this statement",
      transfer,
      [claim("credit")],
      [],
      "debit",
    ],
    [
      "one side kept, the other held the same day",
      transfer,
      [claim("credit")],
      [hold("debit")],
      "debit shared",
    ],
    [
      "one side kept, that side held elsewhere too",
      transfer,
      [claim("credit")],
      [hold("credit", OTHER)],
      "debit",
    ],
    [
      "its debit held by a sibling",
      transfer,
      [],
      [hold("debit", DAY, "B")],
      "debit,credit",
    ],
    [
      "its credit held by a sibling, on its card",
      transfer,
      [],
      [hold("credit", DAY, "B")],
      "debit",
    ],
  ])("%s", (_name, row, claims, holds, open) => {
    const found = openSides({
      row,
      day: DAY,
      claims,
      holds,
      statementAccountId: "A",
      accountIds: POOL,
    });
    expect(
      found.map((s) => (s.shared ? `${s.side} shared` : s.side)).join(),
    ).toBe(open);
  });

  it("offers nothing shared to no day in particular", () => {
    expect(
      openSides({
        row: transfer,
        day: null,
        claims: [],
        holds: [hold("debit")],
        statementAccountId: "A",
        accountIds: POOL,
      }),
    ).toEqual([{ side: "credit", shared: false }]);
  });
});

describe("a line naming a free row", () => {
  it("still takes a held row when that row's free side isn't its own", () => {
    const reference = "612345678901";
    const found = compare(
      {
        accountId: "A",
        accountIds: POOL,
        trackedSince: "2026-01-01",
        period: { start: "2026-12-01", end: "2026-12-31" },
      },
      [
        {
          position: 0,
          day: DAY,
          description: "SAMPLE",
          reference,
          direction: "credit",
          amount: 100,
          balanceAfter: null,
        },
      ],
      // Only the debit of the named transfer is free.
      [{ ...transfer, reference }],
      [hold("credit")],
      [],
    );

    expect(found.lines.get(0)).toMatchObject({
      outcome: "matched",
      transactionId: "t",
    });
  });
});

describe("comparing at random", () => {
  it("takes no side twice and calls nothing missing that is free", () => {
    let seed = 20261225;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(from: readonly T[]) => from[random(from.length)];
    const times = <T>(n: number, make: (i: number) => T) =>
      Array.from({ length: n }, (_, i) => make(i));

    const days = [DAY, OTHER, "2026-12-05"];
    const amounts = [100, 200];
    const directions = ["debit", "credit"] as const;
    const references = [null, null, null, "612345", "612345678901"];
    const shapes: Partial<BookRow>[] = [
      { accountId: "A" },
      { accountId: "B" },
      { accountId: "A", direction: "credit" },
      { accountId: "A", settledAccountId: "B" },
      { accountId: "B", settledAccountId: "A" },
      { accountId: "bank", settledAccountId: "A" },
      { accountId: "bank", settledAccountId: "B" },
    ];
    let matched = 0;
    let missing = 0;

    for (let round = 0; round < 6_000; round++) {
      const rows = times(1 + random(4), (i) =>
        book({
          ...pick(shapes),
          id: `t${i}`,
          amount: pick(amounts),
          day: pick(days),
          reference: pick(references),
        }),
      );
      const sides = rows.flatMap((row) => {
        const paid = POOL.includes(row.accountId as string);
        const settled = POOL.includes(row.settledAccountId ?? "");
        const own = settled
          ? paid
            ? directions
            : (["credit"] as const)
          : [row.direction];
        const two = paid && settled;
        return own.map((direction) => ({ row, direction, two }));
      });
      const claims: Claim[] = [];
      const holds: Holder[] = [];
      for (const { row, direction } of sides) {
        const held = { transactionId: row.id, direction };
        if (random(6) === 0) claims.push(held);
        for (const accountId of POOL) {
          if (random(5) === 0) {
            holds.push({ ...held, accountId, lineId: "l", day: pick(days) });
          }
        }
      }
      const lines: StatementLine[] = times(1 + random(5), (position) => ({
        position,
        day: pick(days),
        description: "SAMPLE",
        reference: pick(references),
        direction: pick(directions),
        amount: pick(amounts),
        balanceAfter: null,
      }));

      const found = compare(
        {
          accountId: "A",
          accountIds: POOL,
          trackedSince: "2026-01-01",
          period: { start: "2026-12-01", end: "2026-12-31" },
        },
        lines,
        rows,
        holds,
        claims,
      ).lines;

      const taken = [
        ...claims,
        ...lines.flatMap(({ position, direction }) => {
          const transactionId = found.get(position)?.transactionId;
          return transactionId ? [{ transactionId, direction }] : [];
        }),
      ];
      const failure = () =>
        JSON.stringify({
          round,
          rows,
          claims,
          holds,
          lines,
          found: [...found.values()],
        });
      /** Free to a line of this day, worked out apart from the code. */
      const free = (at: (typeof sides)[number], day: string) => {
        const mine = <T extends Claim>(list: T[]) =>
          list.filter(
            (c) =>
              c.transactionId === at.row.id &&
              (!at.two || c.direction === at.direction),
          );
        const overlap = mine(holds).filter((h) => h.accountId === "A");
        const sibling = mine(holds).filter((h) => h.accountId !== "A");
        const onCard =
          at.direction === "credit" &&
          POOL.includes(at.row.settledAccountId ?? "")
            ? at.row.settledAccountId
            : at.row.accountId;
        return (
          mine(taken).length === 0 &&
          (overlap.length === 0 || overlap.some((h) => h.day === day)) &&
          (sibling.length === 0 || onCard === "A")
        );
      };

      const run = taken.slice(claims.length);
      for (const [i, one] of run.entries()) {
        const at = sides.find(
          (s) =>
            s.row.id === one.transactionId && s.direction === one.direction,
        );
        expect(at, failure()).toBeDefined();
        const again = [...claims, ...run.slice(i + 1)].filter(
          (c) =>
            c.transactionId === one.transactionId &&
            (!at?.two || c.direction === one.direction),
        );
        expect(again, failure()).toEqual([]);
      }
      matched += run.length;
      for (const line of lines) {
        if (found.get(line.position)?.outcome !== "missing") continue;
        missing++;
        const spare = sides.filter(
          (s) =>
            s.direction === line.direction &&
            s.row.amount === line.amount &&
            s.row.day === line.day &&
            free(s, line.day),
        );
        expect(spare, failure()).toEqual([]);
      }
    }
    // Both outcomes turn up often enough for the checks to mean something.
    expect(matched).toBeGreaterThan(1_000);
    expect(missing).toBeGreaterThan(1_000);
  });
});
