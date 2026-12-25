import { describe, expect, it } from "vitest";
import {
  type FixEntry,
  type FixLine,
  looksMistyped,
  planFix,
  suggestFixes,
} from "./statement-fix";

const entry = (over: Partial<FixEntry> = {}): FixEntry => ({
  id: "e",
  day: "2026-11-14",
  direction: "debit",
  amount: 1_600_000,
  currency: "INR",
  type: "transaction",
  ...over,
});
const line = (id: string, amount: number, over: Partial<FixLine> = {}) => ({
  id,
  day: "2026-11-14",
  direction: "debit" as const,
  amount,
  outcome: "added" as const,
  transactionStatus: "needs_review",
  ...over,
});
const three = [
  line("a", 200_000),
  line("b", 900_000),
  line("c", 500_000),
] satisfies FixLine[];

describe("planFix", () => {
  it("ties or splits an entry the lines add up to", () => {
    expect(planFix("link", entry(), three)).toEqual({ ok: true, change: {} });
    expect(planFix("split", entry(), three)).toEqual({ ok: true, change: {} });
  });

  it.each([
    ["none", [], /at least one/],
    ["too little", three.slice(1), /don't add up/],
    [
      "the other way",
      [line("a", 1_600_000, { direction: "credit" })],
      /other way/,
    ],
    ["days off", [line("a", 1_600_000, { day: "2026-11-18" })], /3 days/],
    [
      "confirmed already",
      [line("a", 1_600_000, { transactionStatus: "confirmed" })],
      /already in your books/,
    ],
    [
      "from before tracking",
      [
        line("a", 1_600_000, {
          outcome: "before_tracking",
          transactionStatus: null,
        }),
      ],
      /already in your books/,
    ],
  ] as [string, FixLine[], RegExp][])(
    "won't tie lines: %s",
    (_, lines, why) => {
      const plan = planFix("link", entry(), lines);
      expect(plan.ok ? "" : plan.error).toMatch(why);
    },
  );

  it("corrects only what differs, and the day only past the window", () => {
    expect(
      planFix("correct", entry(), [
        line("a", 1_600_000, { day: "2026-11-16" }),
      ]),
    ).toEqual({ ok: true, change: {} });
    expect(
      planFix("correct", entry(), [
        line("a", 1_400_000, { day: "2026-11-20", direction: "credit" }),
      ]),
    ).toEqual({
      ok: true,
      change: { amount: 1_400_000, day: "2026-11-20", direction: "credit" },
    });
  });

  it("keeps transfers one way and whole, and other currencies out", () => {
    const transfer = entry({ type: "transfer" });
    expect(
      planFix("correct", transfer, [
        line("a", 1_600_000, { direction: "credit" }),
      ]).ok,
    ).toBe(false);
    expect(planFix("split", transfer, three).ok).toBe(false);
    expect(planFix("link", transfer, three).ok).toBe(true);
    expect(planFix("link", entry({ currency: "USD" }), three).ok).toBe(false);
  });
});

describe("looksMistyped", () => {
  it.each([
    [259_200, 295_200, true],
    [259_200, 259_300, true],
    [259_200, 2_592_000, true],
    [200_000, 900_000, false],
    [50_000, 500_000, false],
    [259_200, 731_700, false],
    [259_200, 259_200, false],
  ])("%i and %i: %s", (a, b, expected) => {
    expect(looksMistyped(a, b)).toBe(expected);
  });
});

describe("suggestFixes", () => {
  const suggest = (lines: FixLine[], entries = [entry()]) =>
    Object.fromEntries(suggestFixes(entries, lines));

  it("offers the only lines that add up", () => {
    expect(suggest([...three, line("d", 200)])).toEqual({
      e: { lineIds: ["a", "b", "c"], actions: ["link", "split"], change: {} },
    });
  });

  it("stays quiet when two sets of lines add up", () => {
    expect(suggest([...three, line("d", 200_000)])).toEqual({});
  });

  it("suggests no correction when several sets of lines add up exactly", () => {
    const amounts = [10_000, 2_300, 8_000, 4_300, 12_400];
    expect(
      suggest(
        amounts.map((amount) => line(String(amount), amount)),
        [entry({ amount: 12_300 })],
      ),
    ).toEqual({});
  });

  it("stays quiet when two entries want the same lines", () => {
    expect(suggest(three, [entry(), entry({ id: "f" })])).toEqual({});
  });

  it("leaves dismissed lines alone", () => {
    expect(
      suggest([
        ...three.slice(1),
        line("a", 200_000, { outcome: "dismissed" as never }),
      ]),
    ).toEqual({});
  });

  it("offers the one line a single mistake explains", () => {
    const mistyped = entry({ amount: 259_200 });
    expect(suggest([line("a", 295_200)], [mistyped])).toEqual({
      e: {
        lineIds: ["a"],
        actions: ["correct"],
        change: { amount: 295_200 },
      },
    });
    expect(
      suggest([line("a", 1_600_000, { day: "2026-11-25" })]).e.change,
    ).toEqual({ day: "2026-11-25" });
    expect(
      suggest([line("a", 1_600_000, { direction: "credit" as never })]).e
        .change,
    ).toEqual({ direction: "credit" });
    expect(
      suggest([line("a", 295_200), line("b", 259_300)], [mistyped]),
    ).toEqual({});
  });

  it("gives up quickly on a crowd of lines", () => {
    const crowd = Array.from({ length: 200 }, (_, i) =>
      line(`l${i}`, 1000 + i),
    );
    const started = performance.now();
    suggest(crowd, [entry({ amount: 999_999 })]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
