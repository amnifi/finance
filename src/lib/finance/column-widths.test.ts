import { describe, expect, it } from "vitest";
import {
  COLUMN_MAX_REM,
  COLUMN_MIN_REM,
  clampWidth,
  type GridTrack,
  gridMinWidth,
  gridTemplate,
  parseWidths,
  pinFits,
  UNPINNED_MIN_REM,
  withWidth,
} from "./column-widths";

const tracks: GridTrack[] = [
  { size: "4rem", min: 4 },
  { size: "8rem", min: 8, column: "date" },
  { size: "minmax(9rem,2fr)", min: 9, column: "description" },
  { size: "5rem", min: 5 },
];

describe("gridTemplate", () => {
  it("keeps the default sizes with no widths set", () => {
    expect(gridTemplate(tracks, {})).toBe("4rem 8rem minmax(9rem,2fr) 5rem");
  });

  it("fixes a resized column and leaves the rest flexible", () => {
    expect(gridTemplate(tracks, { description: 20 })).toBe(
      "4rem 8rem 20rem 5rem",
    );
  });
});

describe("gridMinWidth", () => {
  it("adds each track's minimum, plus slack for the border", () => {
    expect(gridMinWidth(tracks, {})).toBe("26.25rem");
  });

  it("counts a resized column at its width", () => {
    expect(gridMinWidth(tracks, { date: 4, description: 30 })).toBe("43.25rem");
  });
});

describe("clampWidth", () => {
  it("bounds and rounds to an eighth", () => {
    expect(clampWidth(1)).toBe(COLUMN_MIN_REM);
    expect(clampWidth(500)).toBe(COLUMN_MAX_REM);
    expect(clampWidth(10.1)).toBe(10.125);
  });
});

describe("parseWidths", () => {
  it("keeps known columns with usable numbers", () => {
    const raw = JSON.stringify({
      date: 10,
      description: 1,
      gone: 12,
      notes: "wide",
    });
    expect(parseWidths(raw, tracks)).toEqual({
      date: 10,
      description: COLUMN_MIN_REM,
    });
  });

  it("drops anything that isn't a record", () => {
    expect(parseWidths(null, tracks)).toEqual({});
    expect(parseWidths("not json", tracks)).toEqual({});
    expect(parseWidths("[1,2]", tracks)).toEqual({});
    expect(parseWidths("null", tracks)).toEqual({});
  });
});

describe("withWidth", () => {
  it("sets and clears one column", () => {
    const set = withWidth({ date: 10 }, "description", 12);
    expect(set).toEqual({ date: 10, description: 12 });
    expect(withWidth(set, "date", null)).toEqual({ description: 12 });
  });
});

describe("pinFits", () => {
  const rem = 16;

  it("keeps columns pinned while the rest has room beside them", () => {
    expect(pinFits(720, 21.5 * rem, rem)).toBe(true);
  });

  it("lets go of one dragged so wide it would cover the rest", () => {
    expect(pinFits(1230, (COLUMN_MAX_REM + 14) * rem, rem)).toBe(false);
  });

  it("counts the last pixel of room as enough, and one less as not", () => {
    const pinned = 20 * rem;
    const room = UNPINNED_MIN_REM * rem;
    expect(pinFits(pinned + room, pinned, rem)).toBe(true);
    expect(pinFits(pinned + room - 1, pinned, rem)).toBe(false);
  });
});
