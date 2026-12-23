import { describe, expect, it } from "vitest";
import { formatWallClock, wallClockToUtc } from "./wall-clock";

describe("wallClockToUtc", () => {
  it("reads the wall clock in the given zone, not the host's", () => {
    // 02:00 in London on a winter date is 02:00 UTC; in summer it is 01:00 UTC.
    expect(
      wallClockToUtc("2026-01-15T02:00", "Europe/London")?.toISOString(),
    ).toBe("2026-01-15T02:00:00.000Z");
    expect(
      wallClockToUtc("2026-07-15T02:00", "Europe/London")?.toISOString(),
    ).toBe("2026-07-15T01:00:00.000Z");
    expect(
      wallClockToUtc("2026-07-15T02:00", "Asia/Kolkata")?.toISOString(),
    ).toBe("2026-07-14T20:30:00.000Z");
  });

  it("survives the instant either side of a DST change", () => {
    // Clocks go back 02:00 -> 01:00 in London on 2026-10-25. 03:00 that day is
    // unambiguous and GMT, so 03:00 UTC.
    expect(
      wallClockToUtc("2026-10-25T03:00", "Europe/London")?.toISOString(),
    ).toBe("2026-10-25T03:00:00.000Z");
  });

  it("is the inverse of formatWallClock", () => {
    const zone = "America/New_York";
    const instant = new Date("2026-03-09T12:34:00.000Z");
    const wall = formatWallClock(instant, zone);
    expect(wallClockToUtc(wall, zone)?.toISOString()).toBe(
      "2026-03-09T12:34:00.000Z",
    );
  });

  it("accepts an ambiguous wall clock, resolving to the later reading", () => {
    // Clocks go back 02:00 -> 01:00 in London on 2026-10-25, so 01:30 happens
    // twice: 00:30 UTC (BST) and 01:30 UTC (GMT). Both are real instants, so
    // this is a time the user may pick — it resolves to the second.
    expect(
      wallClockToUtc("2026-10-25T01:30", "Europe/London")?.toISOString(),
    ).toBe("2026-10-25T01:30:00.000Z");
  });

  it("rejects a wall clock the clocks skip over", () => {
    // London springs forward 01:00 -> 02:00 on 2026-03-29: 01:30 never
    // happens. Previously this returned 02:30 — an hour after the time asked for.
    expect(wallClockToUtc("2026-03-29T01:30", "Europe/London")).toBeNull();
    // New York springs forward 02:00 -> 03:00 on 2026-03-08, and 02:30 there
    // previously resolved to 01:30 — *before* the requested time.
    expect(wallClockToUtc("2026-03-08T02:30", "America/New_York")).toBeNull();
    // The minutes either side of the gap are untouched.
    expect(
      wallClockToUtc("2026-03-29T00:59", "Europe/London")?.toISOString(),
    ).toBe("2026-03-29T00:59:00.000Z");
    expect(
      wallClockToUtc("2026-03-29T02:00", "Europe/London")?.toISOString(),
    ).toBe("2026-03-29T01:00:00.000Z");
  });

  it("rejects a date that does not exist rather than rolling it over", () => {
    // `Date.UTC` turns each of these into a real instant days or months away.
    expect(wallClockToUtc("2026-02-31T10:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-04-31T10:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-00-10T10:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-13-01T10:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-06-00T10:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-06-15T25:00", "UTC")).toBeNull();
    expect(wallClockToUtc("2026-06-15T10:99", "UTC")).toBeNull();
    // A leap day that does exist still does.
    expect(wallClockToUtc("2028-02-29T10:00", "UTC")?.toISOString()).toBe(
      "2028-02-29T10:00:00.000Z",
    );
  });

  it("rejects anything that is not a wall-clock string", () => {
    expect(wallClockToUtc("", "UTC")).toBeNull();
    expect(wallClockToUtc("tomorrow", "UTC")).toBeNull();
    // Anchored: a valid prefix followed by junk is not a valid value.
    expect(wallClockToUtc("2026-06-15T10:00nonsense", "UTC")).toBeNull();
  });

  it("accepts the seconds a datetime-local input may include", () => {
    expect(wallClockToUtc("2026-06-15T10:00:00", "UTC")?.toISOString()).toBe(
      "2026-06-15T10:00:00.000Z",
    );
    expect(wallClockToUtc("2026-06-15T10:00:30", "UTC")?.toISOString()).toBe(
      "2026-06-15T10:00:30.000Z",
    );
  });
});
