/**
 * The look the finance sheets share (transactions, settlement): on a phone
 * each line is a card of boxed inputs, easy to hit; from `lg` up the lines
 * are one flat grid with gridlines, as in a spreadsheet.
 */

/** A cell of the grid from `lg` up: a gridline on its right. */
export const GRID_CELL = "lg:border-r lg:border-border";

/** The row of column headings over a grid, from `lg` up. */
export const GRID_HEAD =
  "hidden border-t border-border bg-muted text-xs font-semibold text-muted-foreground lg:grid lg:items-stretch";

/** One heading in `GRID_HEAD`. */
export const GRID_HEAD_CELL = `flex h-10 min-w-0 items-center px-2.5 ${GRID_CELL}`;

/**
 * The columns pinned to the frame's right edge from `lg` up, so the amount
 * and a row's buttons stay in view while the sheet scrolls sideways. Each
 * brings its own opaque fill (`PIN_FILL` in a row), so the cells sliding
 * under it don't show through. The hairline on the left lies over the last
 * cell's own gridline, and deepens to an edge on whichever pinned column the
 * rest is passing under (`data-edge` on the scroller, `group/sheet`). The
 * amount goes back into the flow (`data-amount="flow"`) where it would leave
 * the other columns no room.
 */
const GRID_PIN = "lg:sticky lg:z-[1] lg:shadow-[-1px_0_0_var(--border)]";
export const PIN_AMOUNT = `${GRID_PIN} lg:right-(--sheet-actions) lg:group-data-[edge=amount]/sheet:pin-edge lg:group-data-[amount=flow]/sheet:relative lg:group-data-[amount=flow]/sheet:right-auto`;
export const PIN_ACTIONS = `${GRID_PIN} lg:right-0 lg:group-data-[edge=actions]/sheet:pin-edge`;

/** A pinned cell's fill inside a `GRID_ROW`: the row's own. */
export const PIN_FILL = "lg:row-fill lg:transition-colors";

/** A line of a grid: a card on a phone, a flat row with a rule above it. */
export const GRID_ROW =
  "surface rounded-2xl p-3 transition-colors lg:min-h-[3.25rem] lg:rounded-none lg:border-0 lg:border-t lg:border-border lg:row-fill lg:p-0 lg:shadow-none lg:[--row-tint:var(--card)] lg:hover:[--row-hover:2.5%]";

/** The cells of a line, laid out by the grid's `--*-cols` from `lg` up. */
export const GRID_CELLS =
  "grid grid-cols-2 gap-2 sm:grid-cols-4 lg:items-stretch lg:gap-0";

/** What is pending on a line, as a tint and hairline ring: no edge stripes. */
export const ROW_ACCENT = {
  new: "bg-success/5 lg:[--row-tint:color-mix(in_oklab,var(--card)_95%,var(--success))]",
  edited:
    "ring-1 ring-info/40 lg:ring-0 lg:[--row-tint:color-mix(in_oklab,var(--card)_95%,var(--info))]",
  removed:
    "bg-destructive/5 lg:[--row-tint:color-mix(in_oklab,var(--card)_95%,var(--destructive))]",
  done: "bg-success/5 lg:[--row-tint:color-mix(in_oklab,var(--card)_95%,var(--success))]",
  error:
    "ring-1 ring-destructive/40 lg:ring-1 lg:ring-inset lg:[--row-tint:color-mix(in_oklab,var(--card)_94%,var(--destructive))]",
  warning:
    "ring-1 ring-warning/50 lg:ring-1 lg:ring-inset lg:[--row-tint:color-mix(in_oklab,var(--card)_93%,var(--warning))]",
} as const;

/**
 * The success and warning inks, deepened to read at text size on a tint
 * (4.5:1); on their own they only do on a plain sheet, or not at all.
 */
export const SUCCESS_INK =
  "text-[color-mix(in_oklab,var(--success)_78%,var(--foreground))]";
export const WARNING_INK =
  "text-[color-mix(in_oklab,var(--warning)_78%,var(--foreground))]";

/**
 * An input or select in a grid. Boxed on a phone; from `lg` up it fills its
 * cell flat and shows a ring only while in use.
 */
export const CELL_INPUT =
  "h-11 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm shadow-xs text-ellipsis outline-none transition-[color,box-shadow,border-color,background-color] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 aria-invalid:border-destructive aria-invalid:ring-1 aria-invalid:ring-destructive/20 disabled:cursor-not-allowed disabled:opacity-40 lg:h-10 lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:hover:bg-muted/60 lg:focus-visible:bg-card lg:focus-visible:ring-2 lg:focus-visible:ring-primary/60 lg:focus-visible:ring-inset lg:aria-invalid:bg-destructive/10 lg:aria-invalid:ring-1 lg:aria-invalid:ring-inset lg:aria-invalid:ring-destructive/60 lg:disabled:opacity-100 dark:bg-input/20 lg:dark:bg-transparent";

/** A cell whose value differs from what is saved. */
export const CELL_CHANGED =
  "border-info/60 bg-info/5 lg:bg-info/10 dark:bg-info/10";

/** Text colours for what a line does to your money. */
export const MONEY_TEXT = {
  out: "text-foreground",
  in: SUCCESS_INK,
  transfer: "text-info",
  bill: "text-foreground",
} as const;

/** A band across a grid between its parts, from `lg` up. */
export const GRID_BAND =
  "flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1 pt-3 text-xs lg:border-t lg:border-border lg:bg-muted lg:px-3 lg:py-1.5 lg:pt-1.5";

/** The dashed "add a line" row at the foot of a grid's part. */
export const GRID_ADD =
  "flex h-11 w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-border text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground lg:h-9 lg:justify-start lg:rounded-none lg:border-0 lg:border-t lg:border-solid lg:border-border lg:px-3";

/** A row's icon button: a 44px target on a phone, 36px from `lg` up. */
export const ROW_ACTION =
  "inline-flex size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 lg:size-9";

/** The "Needs review" chip: warning tint, never the postbox red. */
export const REVIEW_CHIP = `inline-flex h-6 shrink-0 items-center rounded-full bg-warning/15 px-2 text-xs font-semibold whitespace-nowrap ${WARNING_INK}`;
