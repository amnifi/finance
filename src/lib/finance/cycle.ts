import { wallClockToUtc } from "@/lib/wall-clock";
import { FINANCE_TIME_ZONE, financeDayKey, toWallClock } from "./model";

// Lives in `model.ts` so the client can format without this module.
export { toWallClock };

/**
 * Pay cycles. A cycle starts at the moment the salary day is settled and runs
 * to its own end, when one is set, or else to the moment the next cycle
 * starts. Salary lands on the last working day of the month, or a day or two
 * before it, so no fixed date rule fits: the boundary is recorded when it
 * happens, and a date rule is only used to guess the next one.
 *
 * Bounds are instants, so a spend on salary morning before the settlement
 * stays in the old cycle. Calendar helpers below work on `YYYY-MM-DD` days in
 * the finance zone.
 */

export type CycleLike = {
  id: string;
  month: string;
  periodStart: Date;
  /** Exclusive; null runs to the next cycle's start. */
  periodEnd: Date | null;
};

export type CycleWindow = {
  start: Date;
  /** Exclusive; null while the cycle is open-ended and the latest. */
  end: Date | null;
};

const DAY_MS = 86_400_000;

function toUtc(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function fromUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  const date = toUtc(day);
  date.setUTCDate(date.getUTCDate() + days);
  return fromUtc(date);
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to).getTime() - toUtc(from).getTime()) / 86_400_000);
}

/** The last day of `YYYY-MM`, `YYYY-MM-DD`. */
export function lastDayOfMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  // Day 0 of the next month is the last day of this one.
  return fromUtc(new Date(Date.UTC(year, m, 0)));
}

/**
 * The last weekday of a month: when a salary paid "on the last working day"
 * arrives, bank holidays aside. Only ever a guess shown to the owner.
 */
export function lastWeekday(month: string): string {
  let day = lastDayOfMonth(month);
  while ([0, 6].includes(toUtc(day).getUTCDay())) day = addDays(day, -1);
  return day;
}

export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number);
  const index = year * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * The name a cycle starting on `day` gets by default: the month the salary
 * arrived in. A salary that slips into the first week of the next month is
 * still the previous month's.
 */
export function defaultCycleMonth(day: string): string {
  const month = day.slice(0, 7);
  return Number(day.slice(8, 10)) <= 7 ? shiftMonth(month, -1) : month;
}

/** Oldest first. */
export function sortCycles<T extends CycleLike>(cycles: readonly T[]): T[] {
  return [...cycles].sort(
    (a, b) => a.periodStart.getTime() - b.periodStart.getTime(),
  );
}

/** Where a cycle ends: its own end, else the next cycle's start. */
export function cycleEnd(
  cycles: readonly CycleLike[],
  cycle: CycleLike,
): Date | null {
  if (cycle.periodEnd) return cycle.periodEnd;
  const next = sortCycles(cycles).find(
    (c) => c.periodStart.getTime() > cycle.periodStart.getTime(),
  );
  return next?.periodStart ?? null;
}

export function cycleWindow(
  cycles: readonly CycleLike[],
  id: string,
): CycleWindow | null {
  const cycle = cycles.find((c) => c.id === id);
  return cycle
    ? { start: cycle.periodStart, end: cycleEnd(cycles, cycle) }
    : null;
}

/**
 * The cycle a moment falls in, or null in a gap between a cycle that was
 * given an end and the next one starting.
 */
export function cycleAt<T extends CycleLike>(
  cycles: readonly T[],
  at: Date,
): T | null {
  const candidate = sortCycles(cycles)
    .filter((c) => c.periodStart.getTime() <= at.getTime())
    .at(-1);
  if (!candidate) return null;
  const end = cycleEnd(cycles, candidate);
  return !end || at.getTime() < end.getTime() ? candidate : null;
}

/** The latest cycle started before `at`, ended or not. */
export function cycleBefore<T extends CycleLike>(
  cycles: readonly T[],
  at: Date,
): T | null {
  return (
    sortCycles(cycles)
      .filter((c) => c.periodStart.getTime() < at.getTime())
      .at(-1) ?? null
  );
}

/** The cycles just before and after `id`, for stepping between them. */
export function neighbours<T extends CycleLike>(
  cycles: readonly T[],
  id: string,
): { previous: T | null; next: T | null } {
  const sorted = sortCycles(cycles);
  const index = sorted.findIndex((c) => c.id === id);
  return {
    previous: index > 0 ? sorted[index - 1] : null,
    next: index >= 0 ? (sorted[index + 1] ?? null) : null,
  };
}

/** A datetime-local value read in the finance zone, or null. */
export function fromWallClock(value: string | null | undefined): Date | null {
  if (!value) return null;
  return wallClockToUtc(value.slice(0, 16), FINANCE_TIME_ZONE);
}

/** Days that must pass before the next salary can be due. */
const MIN_CYCLE_DAYS = 20;

/**
 * When an open cycle should end: the next salary, guessed as the first last
 * weekday of a month at least 20 days after the start, at the time of day the
 * cycle started. Going by the start rather than the name keeps a cycle
 * started on the 1st (a calendar-month cycle) from running two months.
 */
export function expectedEnd(cycle: Pick<CycleLike, "periodStart">): Date {
  const wall = toWallClock(cycle.periodStart);
  const earliest = addDays(wall.slice(0, 10), MIN_CYCLE_DAYS);
  let month = wall.slice(0, 7);
  while (lastWeekday(month) < earliest) month = shiftMonth(month, 1);
  return fromWallClock(`${lastWeekday(month)}T${wall.slice(11)}`) as Date;
}

export type CycleProgress = {
  /** 1 during the first 24 hours. */
  day: number;
  /** Days in the cycle, the expected length while its end is open. */
  length: number;
  /** Days still to go, at least 1 while the cycle is running. */
  daysLeft: number;
  /** 0-1, how much of the cycle has gone. */
  elapsed: number;
  /** The last day it covers, `YYYY-MM-DD`. */
  lastDay: string;
  /** When it ends, or is expected to. */
  endsAt: Date;
  /** False when the end is a guess. */
  ended: boolean;
  /** True once `now` is past the end. */
  closed: boolean;
};

/**
 * Where `now` sits in a cycle. A closed cycle is fully elapsed; an open one
 * runs to the expected next salary, and a salary that is late simply holds
 * the cycle on its last day rather than going past 100%.
 */
export function cycleProgress(
  cycle: Pick<CycleLike, "month" | "periodStart">,
  end: Date | null,
  now: Date,
): CycleProgress {
  const endsAt = end ?? expectedEnd(cycle);
  const total = Math.max(1, endsAt.getTime() - cycle.periodStart.getTime());
  const length = Math.max(1, Math.ceil(total / DAY_MS));
  const gone = now.getTime() - cycle.periodStart.getTime();
  const closed = end !== null && now.getTime() >= end.getTime();
  const day = closed
    ? length
    : Math.min(length, Math.max(1, Math.floor(gone / DAY_MS) + 1));
  return {
    day,
    length,
    daysLeft: closed ? 0 : Math.max(1, length - day + 1),
    elapsed: closed ? 1 : Math.min(1, Math.max(0, gone / total)),
    lastDay: financeDayKey(new Date(endsAt.getTime() - 1)),
    endsAt,
    ended: end !== null,
    closed,
  };
}

const momentFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

/** "29 Sep, 9:00 am". */
export function formatMoment(at: Date): string {
  return momentFormat.format(at);
}

const dayFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** "29 Sep" from `2026-09-29`. */
export function formatDay(day: string): string {
  return dayFormat.format(new Date(`${day}T12:00:00Z`));
}

/** "September 2026" from `2026-09`. */
export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}-15T12:00:00Z`));
}

/** `YYYY-MM-DD`, or null when it is not a real calendar day. */
export function parseDay(value: string | undefined | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  // `2026-13-01` is an Invalid Date, whose `toISOString()` throws.
  const parsed = toUtc(value);
  return !Number.isNaN(parsed.getTime()) && fromUtc(parsed) === value
    ? value
    : null;
}

export type CycleBounds = {
  month: string;
  periodStart: Date;
  periodEnd: Date | null;
};

/** A neighbour's edge that moves so a cycle can take its new place. */
export type CycleMove = {
  id: string;
  month: string;
  periodStart?: Date;
  periodEnd?: Date;
};

/**
 * Fits a cycle with `bounds` among `others` (the owner's other cycles). Its
 * month and start must be new and in the same order as everyone else's: a
 * later month never starts earlier. Where it overlaps a neighbour, the
 * shared edge moves with it, the way dragging the line between two cells
 * does: the cycle before ends where this one starts, and the cycle after
 * starts where this one ends. A neighbour that would be squeezed to nothing
 * is refused instead.
 */
export function placeCycle(
  others: readonly CycleLike[],
  bounds: CycleBounds,
): { error: string } | { moves: CycleMove[] } {
  const { month, periodStart, periodEnd } = bounds;
  const sorted = sortCycles(others);
  const start = periodStart.getTime();
  if (sorted.some((c) => c.month === month)) {
    return { error: `${monthLabel(month)} is already started.` };
  }
  if (sorted.some((c) => c.periodStart.getTime() === start)) {
    return {
      error: `Another cycle already starts at ${formatMoment(periodStart)}.`,
    };
  }
  const outOfOrder = sorted.find(
    (c) => c.month < month !== c.periodStart.getTime() < start,
  );
  if (outOfOrder) {
    return {
      error: `${monthLabel(outOfOrder.month)} starts ${formatMoment(outOfOrder.periodStart)}, so ${monthLabel(month)} can't start ${formatMoment(periodStart)}.`,
    };
  }

  const moves: CycleMove[] = [];
  const before = sorted.filter((c) => c.periodStart.getTime() < start).at(-1);
  if (before?.periodEnd && before.periodEnd.getTime() > start) {
    moves.push({ id: before.id, month: before.month, periodEnd: periodStart });
  }
  const afterIndex = sorted.findIndex((c) => c.periodStart.getTime() > start);
  const after = afterIndex >= 0 ? sorted[afterIndex] : null;
  if (after && periodEnd && periodEnd.getTime() > after.periodStart.getTime()) {
    const afterEnd = after.periodEnd ?? sorted[afterIndex + 1]?.periodStart;
    if (afterEnd && periodEnd.getTime() >= afterEnd.getTime()) {
      return {
        error: `Ending ${formatMoment(periodEnd)} would cover all of ${monthLabel(after.month)}. End it earlier, or remove ${monthLabel(after.month)} first.`,
      };
    }
    moves.push({ id: after.id, month: after.month, periodStart: periodEnd });
  }
  return { moves };
}

/** A settlement line that is paid or ticked done, and when. */
export type PaidLine = { cycleId: string; name: string; at: Date };

/**
 * The first paid line that placing a cycle at `bounds` (with `moves`, from
 * `placeCycle`) would take out of its own cycle, with the month it belongs
 * to, or null when every paid line stays inside. Starting December before
 * the time November's bills were paid would otherwise count those payments
 * in December, though they sit on November's sheet.
 *
 * `selfId` is the cycle being moved, or null for one being started (which
 * has no lines yet).
 */
export function paidLineCut(
  others: readonly CycleLike[],
  bounds: CycleBounds,
  moves: readonly CycleMove[],
  selfId: string | null,
  paid: readonly PaidLine[],
): { line: PaidLine; month: string } | null {
  const placed: CycleLike[] = others
    .filter((c) => c.id !== selfId)
    .map((c) => {
      const move = moves.find((m) => m.id === c.id);
      return move
        ? {
            ...c,
            periodStart: move.periodStart ?? c.periodStart,
            periodEnd: move.periodEnd ?? c.periodEnd,
          }
        : c;
    });
  placed.push({ id: selfId ?? "", ...bounds });
  const inside = (
    cycles: readonly CycleLike[],
    cycle: CycleLike,
    at: number,
  ) => {
    const end = cycleEnd(cycles, cycle);
    return at >= cycle.periodStart.getTime() && (!end || at < end.getTime());
  };
  // Only a line the change takes out of its cycle counts: one already
  // outside it is no reason to refuse an edit, which may be the repair.
  for (const line of paid) {
    const before = others.find((c) => c.id === line.cycleId);
    const after = placed.find((c) => c.id === line.cycleId);
    if (!before || !after) continue;
    const at = line.at.getTime();
    if (inside(others, before, at) && !inside(placed, after, at)) {
      return { line, month: after.month };
    }
  }
  return null;
}
