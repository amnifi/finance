/**
 * Column widths for the finance sheets' grids (transactions, settlement),
 * which a person can drag wider or narrower from `lg` up.
 *
 * A grid is a list of tracks. A track with a `column` can be resized: once it
 * has a width of its own it is that many rem, fixed, and the rest of the grid
 * keeps its flexible tracks. Widths are kept per column name, not position,
 * so adding or reordering a column never hands its width to another.
 */

/** One track of a grid: its CSS size, and the narrowest it gets, in rem. */
export type GridTrack = {
  size: string;
  min: number;
  /** Set for a track a person can resize. */
  column?: string;
};

/** Widths set by hand, in rem, by column name. */
export type ColumnWidths = Readonly<Record<string, number>>;

/** The narrowest a column can be dragged: room for a few characters. */
export const COLUMN_MIN_REM = 3;

/** The widest a column can be dragged. */
export const COLUMN_MAX_REM = 48;

/** A width a column can take, rounded to an eighth of a rem. */
export function clampWidth(rem: number): number {
  const bounded = Math.min(COLUMN_MAX_REM, Math.max(COLUMN_MIN_REM, rem));
  return Math.round(bounded * 8) / 8;
}

/** The `grid-template-columns` for the tracks, with any widths set by hand. */
export function gridTemplate(
  tracks: readonly GridTrack[],
  widths: ColumnWidths,
): string {
  return tracks
    .map((track) => {
      const width = track.column ? widths[track.column] : undefined;
      return width === undefined ? track.size : `${width}rem`;
    })
    .join(" ");
}

/**
 * The narrowest the whole grid gets: each track's minimum, or its width if
 * one was set. Below it the grid scrolls sideways inside its frame. The
 * quarter rem is slack for the frame's border.
 */
export function gridMinWidth(
  tracks: readonly GridTrack[],
  widths: ColumnWidths,
): string {
  const total = tracks.reduce((sum, track) => {
    const width = track.column ? widths[track.column] : undefined;
    return sum + (width ?? track.min);
  }, 0);
  return `${total + 0.25}rem`;
}

/**
 * What the pinned columns must leave uncovered, in rem: room to read one of
 * the sheet's wider columns beside them.
 */
export const UNPINNED_MIN_REM = 18;

/**
 * Whether columns `pinned` px wide can stay over the edge of a frame `view`
 * px wide. A column dragged wide enough would otherwise cover the rest for
 * good: no amount of sideways scrolling brings them out from under it.
 */
export function pinFits(view: number, pinned: number, rootPx: number): boolean {
  return view - pinned >= UNPINNED_MIN_REM * rootPx;
}

/**
 * Widths read back from storage, keeping only columns the grid still has
 * and numbers it can use. Anything else is dropped, never trusted.
 */
export function parseWidths(
  raw: string | null,
  tracks: readonly GridTrack[],
): ColumnWidths {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const record = parsed as Record<string, unknown>;
  const widths: Record<string, number> = {};
  for (const track of tracks) {
    const value = track.column ? record[track.column] : undefined;
    if (track.column && typeof value === "number" && Number.isFinite(value)) {
      widths[track.column] = clampWidth(value);
    }
  }
  return widths;
}

/** `widths` with one column set, or cleared back to its default with `null`. */
export function withWidth(
  widths: ColumnWidths,
  column: string,
  rem: number | null,
): ColumnWidths {
  const { [column]: _, ...rest } = widths;
  return rem === null ? rest : { ...rest, [column]: clampWidth(rem) };
}
