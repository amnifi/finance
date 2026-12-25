import { describe, expect, it } from "vitest";
import { type BalanceCheck, type CoverView, coverOf } from "./balance-cover";

/** A check, with the books less the bank on its day; null when unknown. */
type Known = BalanceCheck & { off: number | null };
const check = (over: Partial<Known> = {}): Known => ({
  id: "c",
  day: "2026-10-07",
  madeAt: "2026-10-07T18:15:00.000Z",
  madeDay: "2026-10-07",
  amount: 1_250_000,
  off: 0,
  ...over,
});
const view = (
  checks: Known[],
  books = 1_000_000,
  bank = 1_000_000,
  between: CoverView["days"] = [],
): CoverView => ({
  statements: [
    { start: "2026-10-01", end: "2026-10-31", books, bank, waiting: 0 },
  ],
  days: [
    ...checks.flatMap(({ day, off }) => (off === null ? [] : [{ day, off }])),
    ...between,
    { day: "2026-10-31", off: books - bank },
  ],
  checks,
});
const move = (
  delta: number,
  day: string,
  recordedAt: string | null = null,
) => ({
  delta,
  day,
  recordedAt,
});

describe("coverOf", () => {
  it("takes money from before a check out of it", () => {
    expect(coverOf(view([check()]), move(-500, "2026-10-04"))?.id).toBe("c");
  });

  it("leaves a check alone when the books were short of the bank", () => {
    // Recorded later than the check, the books lacked it on both days.
    expect(
      coverOf(view([check({ off: 500 })], 1_000_500), move(-500, "2026-10-04")),
    ).toBeNull();
    expect(coverOf(view([check()], 1_000_500), move(-500, "2026-10-20"))).toBe(
      null,
    );
  });

  it("finds a check that was wrong by money that came after it", () => {
    const wrong = view([check({ off: 400 })]);
    expect(coverOf(wrong, move(200, "2026-10-23"))?.id).toBe("c");
    // Not by money going the other way.
    expect(coverOf(wrong, move(-200_000, "2026-10-14"))).toBeNull();
  });

  it("reads a view that has the move in it already", () => {
    const posted = view([check({ off: 400 })], 1_000_200);
    expect(coverOf(posted, move(200, "2026-10-23"), true)?.id).toBe("c");
  });

  it("with no bank balance that day, goes by when the check was made", () => {
    const late = check({
      day: "2026-12-07",
      madeAt: "2026-12-07T10:00:00.000Z",
      madeDay: "2026-12-07",
      off: null,
    });
    const books = view([late], 1_000_500);
    expect(coverOf(books, move(-500, "2026-10-04"))?.id).toBe("c");
    expect(
      coverOf(books, move(-500, "2026-10-04", "2026-11-01T00:00:00.000Z"))?.id,
    ).toBe("c");
    // Put in the books after the check, so the check never saw it.
    expect(
      coverOf(books, move(-500, "2026-10-04", "2026-12-20T00:00:00.000Z")),
    ).toBeNull();
    // The money moved after the check.
    expect(coverOf(books, move(-500, "2026-12-20"))).toBeNull();
  });

  it("picks the first check made after the money moved", () => {
    const second = check({
      id: "d",
      day: "2026-10-20",
      madeAt: "2026-10-20T10:00:00.000Z",
      madeDay: "2026-10-20",
    });
    expect(coverOf(view([second, check()]), move(-5, "2026-10-04"))?.id).toBe(
      "c",
    );
    expect(coverOf(view([second, check()]), move(-5, "2026-10-14"))?.id).toBe(
      "d",
    );
  });

  it("leaves an early check alone when a later day already agrees", () => {
    // Off by 12,496 on the 3rd, which the check of the 7th then made up for.
    const early = check({
      id: "early",
      day: "2026-10-03",
      madeAt: "2026-10-03T03:00:00.000Z",
      madeDay: "2026-10-03",
      off: -1_249_600,
    });
    const both = view([early, check({ off: 400 })]);
    expect(coverOf(both, move(-200_000, "2026-10-14"))).toBeNull();
    expect(coverOf(both, move(200, "2026-10-23"))?.id).toBe("c");
  });

  it("leaves a check alone when a day in between would get worse", () => {
    const cover = (off: number) =>
      coverOf(
        view([check()], 1_000_000, 1_000_000, [{ day: "2026-10-15", off }]),
        move(-500, "2026-10-04"),
      );
    expect(cover(0)?.id).toBe("c");
    // The bank says the books were 5.00 over on the 15th: this explains it.
    expect(cover(500)).toBeNull();
  });

  it("counts an entry still waiting on a line in the days already", () => {
    const over = view([check({ off: -500 })], 999_500);
    const waiting = { ...move(-500, "2026-10-04"), waiting: true };
    expect(coverOf(over, waiting)?.id).toBe("c");
    expect(coverOf(view([check()]), waiting)).toBeNull();
  });

  it("knows a check made while the entry was in the books before", () => {
    const late = check({
      day: "2026-12-07",
      madeAt: "2026-12-07T10:00:00.000Z",
      madeDay: "2026-12-07",
      off: null,
    });
    const books = view([late], 1_000_500);
    const again = (from: string, to: string) =>
      coverOf(books, {
        ...move(-500, "2026-10-04"),
        spells: [{ from, to }],
      });
    expect(again("2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z")).toBeNull();
    expect(again("2026-11-01T00:00:00Z", "2026-11-20T00:00:00Z")?.id).toBe("c");
  });

  it("does nothing without a check or a move", () => {
    expect(coverOf(view([]), move(-5, "2026-10-04"))).toBeNull();
    expect(coverOf(view([check()]), move(0, "2026-10-04"))).toBeNull();
  });
});
