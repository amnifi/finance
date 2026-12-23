/**
 * Wall-clock time (`"YYYY-MM-DDTHH:MM"`) in a named IANA zone, to and from a
 * UTC instant. Finance reads and writes every date in `FINANCE_TIME_ZONE`,
 * whatever zone the browser or the server runs in. No imports, so client
 * components can use it too.
 */

/** Milliseconds `timeZone` is ahead of UTC at `date`. */
function timezoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number.parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - date.getTime();
}

/** Anchored: trailing characters are a malformed value, not something to ignore. */
const WALL_CLOCK_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** Whether a string is shaped like a wall clock, regardless of whether that
 * time exists in any particular zone. Lets the caller tell "nothing was
 * picked" apart from "that minute does not happen there". */
export function isWallClockFormat(value: string): boolean {
  return WALL_CLOCK_RE.test(value);
}

/**
 * `"YYYY-MM-DDTHH:MM"` read as wall-clock time in `timeZone`, as a UTC instant.
 * `null` for anything that is not a real time in that zone.
 *
 * The browser's `datetime-local` input has no timezone of its own, and the
 * one the user picked is usually the server's, not the browser's — so the
 * conversion cannot be left to `new Date(value)`. Two passes: guess with the
 * offset at the naive instant, then re-resolve with the offset that actually
 * applies there, which is what makes a time on either side of a DST boundary
 * land on the hour the user typed.
 *
 * Two passes are not enough on their own, because two kinds of input have no
 * instant to land on and `Date.UTC` invents one anyway:
 *
 * - A date that does not exist. `Date.UTC` rolls over, so `2026-02-31T10:00`
 *   becomes 3 March — a time silently moved three days from the day that
 *   was typed. Caught by reading the components back off the naive
 *   instant.
 * - A wall clock inside a DST spring-forward gap. `2026-03-29T01:30` in
 *   London is a minute that never happens; the offsets on either side of it
 *   disagree, and the result lands at 02:30 — or, for
 *   `2026-03-08T02:30` in New York, at 01:30, *before* the time requested.
 *   Caught by formatting the settled instant back and requiring it to equal
 *   the wall clock asked for.
 *
 * An *ambiguous* wall clock — the hour a fall-back repeats — is a different
 * case and is accepted: both readings are real instants, and this resolves to
 * the second (post-transition) one rather than refusing a time the user can
 * legitimately pick.
 */
export function wallClockToUtc(
  wallClock: string,
  timeZone: string,
): Date | null {
  const match = WALL_CLOCK_RE.exec(wallClock);
  if (!match) return null;
  // Not `match.map(Number)`: the optional seconds group is `undefined` when it
  // did not match, and `Number(undefined)` is NaN, not the 0 a default would give.
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const naive = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(naive)) return null;
  // `Date.UTC` normalises out-of-range components instead of rejecting them,
  // so the only way to know 31 February was asked for is to read it back.
  const naiveDate = new Date(naive);
  if (
    naiveDate.getUTCFullYear() !== year ||
    naiveDate.getUTCMonth() !== month - 1 ||
    naiveDate.getUTCDate() !== day
  ) {
    return null;
  }

  const firstGuess = new Date(naive - timezoneOffsetMs(naiveDate, timeZone));
  const settled = new Date(naive - timezoneOffsetMs(firstGuess, timeZone));
  if (Number.isNaN(settled.getTime())) return null;
  // The round trip is what rules out a gap: a real wall clock formats back to
  // itself, a skipped one comes back as whatever the clock jumped to.
  if (timezoneOffsetMs(settled, timeZone) !== naive - settled.getTime()) {
    return null;
  }
  return settled;
}

/** `"YYYY-MM-DDTHH:MM"` for `date` read in `timeZone` — the shape a `datetime-local` input wants. */
export function formatWallClock(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
