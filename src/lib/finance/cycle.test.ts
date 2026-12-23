import { describe, expect, it } from "vitest";
import {
  addDays,
  cycleAt,
  cycleBefore,
  cycleProgress,
  cycleWindow,
  daysBetween,
  defaultCycleMonth,
  expectedEnd,
  fromWallClock,
  lastWeekday,
  neighbours,
  paidLineCut,
  parseDay,
  placeCycle,
  shiftMonth,
  toWallClock,
} from "./cycle";

/** A moment in India, `YYYY-MM-DDTHH:mm`. */
const ist = (wallClock: string) => fromWallClock(wallClock) as Date;

const cycles = [
  {
    id: "oct",
    month: "2026-10",
    periodStart: ist("2026-10-30T08:00"),
    periodEnd: null,
  },
  {
    id: "aug",
    month: "2026-08",
    periodStart: ist("2026-08-28T09:00"),
    periodEnd: null,
  },
  {
    id: "sep",
    month: "2026-09",
    periodStart: ist("2026-09-29T08:30"),
    periodEnd: null,
  },
];

describe("day arithmetic", () => {
  it("adds and counts days across months and years", () => {
    expect(addDays("2026-09-29", 3)).toBe("2026-10-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(daysBetween("2026-09-29", "2026-10-30")).toBe(31);
    expect(daysBetween("2026-10-30", "2026-09-29")).toBe(-31);
  });

  it("shifts months across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("finds the last weekday of a month", () => {
    // 31 Oct 2026 is a Saturday.
    expect(lastWeekday("2026-10")).toBe("2026-10-30");
    // 30 Sep 2026 is a Wednesday.
    expect(lastWeekday("2026-09")).toBe("2026-09-30");
    // 31 May 2026 is a Sunday.
    expect(lastWeekday("2026-05")).toBe("2026-05-29");
  });

  it("parses only real days", () => {
    expect(parseDay("2026-02-28")).toBe("2026-02-28");
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("29/09/2026")).toBeNull();
    expect(parseDay(undefined)).toBeNull();
  });
});

describe("cycle naming", () => {
  it("names a cycle for the month its salary arrived in", () => {
    expect(defaultCycleMonth("2026-09-29")).toBe("2026-09");
    expect(defaultCycleMonth("2026-09-28")).toBe("2026-09");
  });

  it("keeps a salary that slipped into the next month's first week", () => {
    expect(defaultCycleMonth("2026-10-01")).toBe("2026-09");
    expect(defaultCycleMonth("2026-10-07")).toBe("2026-09");
    expect(defaultCycleMonth("2026-10-08")).toBe("2026-10");
  });
});

describe("wall clock", () => {
  it("reads and writes moments in India", () => {
    const at = ist("2026-09-29T08:30");
    expect(at.toISOString()).toBe("2026-09-29T03:00:00.000Z");
    expect(toWallClock(at)).toBe("2026-09-29T08:30");
    expect(fromWallClock("")).toBeNull();
  });
});

describe("cycle windows", () => {
  it("runs from its start to the next cycle's start", () => {
    expect(cycleWindow(cycles, "sep")).toEqual({
      start: ist("2026-09-29T08:30"),
      end: ist("2026-10-30T08:00"),
    });
    expect(cycleWindow(cycles, "oct")?.end).toBeNull();
    expect(cycleWindow(cycles, "missing")).toBeNull();
  });

  it("puts salary-morning spending before the settlement in the old cycle", () => {
    expect(cycleAt(cycles, ist("2026-09-29T08:29"))?.id).toBe("aug");
    expect(cycleAt(cycles, ist("2026-09-29T08:30"))?.id).toBe("sep");
    expect(cycleAt(cycles, ist("2026-10-30T07:59"))?.id).toBe("sep");
    expect(cycleAt(cycles, ist("2026-08-01T00:00"))).toBeNull();
  });

  it("honours a cycle's own end, leaving a gap before the next", () => {
    const ended = cycles.map((c) =>
      c.id === "aug" ? { ...c, periodEnd: ist("2026-09-28T00:00") } : c,
    );
    expect(cycleWindow(ended, "aug")?.end).toEqual(ist("2026-09-28T00:00"));
    expect(cycleAt(ended, ist("2026-09-28T12:00"))).toBeNull();
    expect(cycleBefore(ended, ist("2026-09-28T12:00"))?.id).toBe("aug");
  });

  it("steps between cycles in start order", () => {
    expect(neighbours(cycles, "sep").previous?.id).toBe("aug");
    expect(neighbours(cycles, "sep").next?.id).toBe("oct");
    expect(neighbours(cycles, "oct").next).toBeNull();
  });
});

describe("cycleProgress", () => {
  const sep = { month: "2026-09", periodStart: ist("2026-09-29T08:30") };

  it("expects an open cycle to end on next month's last weekday, same time", () => {
    expect(expectedEnd(sep)).toEqual(ist("2026-10-30T08:30"));
    // A cycle started on the 1st ends with that month, not the next.
    expect(expectedEnd({ periodStart: ist("2026-10-01T00:00") })).toEqual(
      ist("2026-10-30T00:00"),
    );
    const progress = cycleProgress(sep, null, ist("2026-10-03T10:00"));
    expect(progress).toMatchObject({
      day: 5,
      length: 31,
      daysLeft: 27,
      lastDay: "2026-10-30",
      ended: false,
      closed: false,
    });
  });

  it("counts the first 24 hours as day 1", () => {
    expect(cycleProgress(sep, null, ist("2026-09-30T08:00")).day).toBe(1);
  });

  it("holds a late salary's cycle on its last day", () => {
    const progress = cycleProgress(sep, null, ist("2026-11-02T08:00"));
    expect(progress.day).toBe(progress.length);
    expect(progress.daysLeft).toBe(1);
  });

  it("treats a cycle as over once its end has passed", () => {
    const progress = cycleProgress(
      sep,
      ist("2026-10-28T08:30"),
      ist("2026-11-05T00:00"),
    );
    expect(progress).toMatchObject({
      length: 29,
      daysLeft: 0,
      elapsed: 1,
      closed: true,
      lastDay: "2026-10-28",
    });
  });
});

describe("placeCycle", () => {
  const aug = {
    id: "aug",
    month: "2026-08",
    periodStart: ist("2026-08-31T00:00"),
    periodEnd: null,
  };
  const sep = {
    id: "sep",
    month: "2026-09",
    periodStart: ist("2026-09-30T00:00"),
    periodEnd: null,
  };
  const oct = {
    id: "oct",
    month: "2026-10",
    periodStart: ist("2026-10-30T00:00"),
    periodEnd: null,
  };

  it("moves the next cycle's start to a later end", () => {
    expect(
      placeCycle([sep, oct], {
        month: "2026-08",
        periodStart: ist("2026-08-31T00:00"),
        periodEnd: ist("2026-09-30T09:00"),
      }),
    ).toEqual({
      moves: [
        { id: "sep", month: "2026-09", periodStart: ist("2026-09-30T09:00") },
      ],
    });
  });

  it("ends the cycle before where this one now starts", () => {
    const ended = { ...aug, periodEnd: ist("2026-09-30T09:00") };
    expect(
      placeCycle([ended], {
        month: "2026-09",
        periodStart: ist("2026-09-30T08:00"),
        periodEnd: null,
      }),
    ).toEqual({
      moves: [
        { id: "aug", month: "2026-08", periodEnd: ist("2026-09-30T08:00") },
      ],
    });
  });

  it("refuses an end that swallows the next cycle whole", () => {
    const placed = placeCycle([sep, oct], {
      month: "2026-08",
      periodStart: ist("2026-08-31T00:00"),
      periodEnd: ist("2026-10-31T00:00"),
    });
    expect(placed).toHaveProperty("error");
  });

  it("refuses a repeated month and months out of order", () => {
    expect(
      placeCycle([sep], {
        month: "2026-09",
        periodStart: ist("2026-10-01T00:00"),
        periodEnd: null,
      }),
    ).toHaveProperty("error");
    expect(
      placeCycle([sep], {
        month: "2026-10",
        periodStart: ist("2026-09-01T00:00"),
        periodEnd: null,
      }),
    ).toHaveProperty("error");
  });

  it("needs no moves when nothing overlaps", () => {
    expect(
      placeCycle([aug, oct], {
        month: "2026-09",
        periodStart: ist("2026-09-30T08:00"),
        periodEnd: null,
      }),
    ).toEqual({ moves: [] });
  });
});

describe("paidLineCut", () => {
  const nov = {
    id: "nov",
    month: "2026-11",
    periodStart: ist("2026-10-30T09:00"),
    periodEnd: null,
  };
  const paid = [{ cycleId: "nov", name: "Card", at: ist("2026-11-30T14:36") }];
  const start = (wallClock: string) => {
    const bounds = {
      month: "2026-12",
      periodStart: ist(wallClock),
      periodEnd: null,
    };
    const placed = placeCycle([nov], bounds);
    if ("error" in placed) throw new Error(placed.error);
    return paidLineCut([nov], bounds, placed.moves, null, paid);
  };

  it("finds a paid line a new cycle would take from the one before", () => {
    expect(start("2026-11-30T13:30")).toEqual({
      line: paid[0],
      month: "2026-11",
    });
  });

  it("lets a cycle start after the last payment", () => {
    expect(start("2026-11-30T14:45")).toBeNull();
  });

  it("lets a cycle move when a payment already outside it stays outside", () => {
    const dec = {
      id: "dec",
      month: "2026-12",
      periodStart: ist("2026-11-30T13:30"),
      periodEnd: null,
    };
    const late = [
      { cycleId: "nov", name: "Card", at: ist("2026-11-30T15:00") },
    ];
    // Moving December to 14:45 gives November more time, not 15:00.
    const bounds = {
      month: "2026-12",
      periodStart: ist("2026-11-30T14:45"),
      periodEnd: null,
    };
    const placed = placeCycle([nov], bounds);
    if ("error" in placed) throw new Error(placed.error);
    expect(
      paidLineCut([nov, dec], bounds, placed.moves, "dec", late),
    ).toBeNull();
  });

  it("ignores a line already outside a cycle that doesn't move", () => {
    const dec = {
      id: "dec",
      month: "2026-12",
      periodStart: ist("2026-11-30T13:30"),
      periodEnd: null,
    };
    // Moving January leaves November where it was.
    const bounds = {
      month: "2027-01",
      periodStart: ist("2026-12-31T09:00"),
      periodEnd: null,
    };
    expect(paidLineCut([nov, dec], bounds, [], null, paid)).toBeNull();
  });
});
