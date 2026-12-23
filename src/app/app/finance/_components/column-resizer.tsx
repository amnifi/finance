"use client";

import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import {
  type ColumnWidths,
  clampWidth,
  type GridTrack,
  gridMinWidth,
  gridTemplate,
  parseWidths,
  withWidth,
} from "@/lib/finance/column-widths";
import { cn } from "@/lib/utils";

/** The custom properties a grid reads its columns and minimum width from. */
type GridVars = { cols: `--${string}`; min: `--${string}` };

/** Marks the element the grid's custom properties are set on. */
const FRAME_ATTR = "data-column-frame";

const STORAGE_PREFIX = "finance:finance:columns:";

// Same-tab writes don't fire `storage`, so the hook hears them here.
const listeners = new Set<() => void>();

/**
 * What this tab last wrote, by key. It wins over `localStorage`, so resizing
 * still works, and builds on earlier widths, when storage is blocked or full;
 * the widths then last until the page reloads.
 */
const memory = new Map<string, string | null>();

function onStorage(event: StorageEvent) {
  // Another tab wrote: storage is working, so read it again from there.
  if (event.key === null) memory.clear();
  else if (event.key.startsWith(STORAGE_PREFIX)) {
    memory.delete(event.key.slice(STORAGE_PREFIX.length));
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

function readRaw(key: string): string | null {
  if (memory.has(key)) return memory.get(key) ?? null;
  try {
    return window.localStorage.getItem(STORAGE_PREFIX + key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, widths: ColumnWidths) {
  const raw = Object.keys(widths).length === 0 ? null : JSON.stringify(widths);
  memory.set(key, raw);
  try {
    if (raw === null) window.localStorage.removeItem(STORAGE_PREFIX + key);
    else window.localStorage.setItem(STORAGE_PREFIX + key, raw);
  } catch {
    // Storage blocked or full: `memory` keeps the widths for this page.
  }
  for (const listener of listeners) listener();
}

/** Writes a grid's columns straight onto its frame, ahead of React. */
function paint(frame: HTMLElement, style: Record<string, string>) {
  for (const [name, value] of Object.entries(style)) {
    frame.style.setProperty(name, value);
  }
}

export function rootFontPx(): number {
  return (
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  );
}

/**
 * Column widths a person has dragged for one grid, kept in this browser.
 * Put `style` and `frameProps` on the element that holds the whole grid
 * (headings, rows and footer), so every line reads the same columns, and
 * `resizer(column, label)` in each resizable heading.
 *
 * The server renders the default widths; saved ones apply once hydrated.
 */
export function useColumnWidths(
  storageKey: string,
  tracks: readonly GridTrack[],
  vars: GridVars,
) {
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(storageKey),
    () => null,
  );
  const widths = useMemo(() => parseWidths(raw, tracks), [raw, tracks]);

  const styleOf = useCallback(
    (next: ColumnWidths) => ({
      [vars.cols]: gridTemplate(tracks, next),
      [vars.min]: gridMinWidth(tracks, next),
    }),
    [tracks, vars.cols, vars.min],
  );

  const commit = useCallback(
    (next: ColumnWidths) => writeRaw(storageKey, next),
    [storageKey],
  );

  return {
    style: styleOf(widths) as React.CSSProperties,
    frameProps: { [FRAME_ATTR]: "" },
    /** Widths set by hand, in rem, by column. */
    widths,
    customized: Object.keys(widths).length > 0,
    reset: () => commit({}),
    resizer: (column: string, label: string) => (
      <ColumnResizer
        label={label}
        width={widths[column]}
        onPreview={(frame, rem) =>
          paint(frame, styleOf(withWidth(widths, column, rem)))
        }
        onRevert={(frame) => paint(frame, styleOf(widths))}
        onCommit={(frame, rem) => {
          const next = withWidth(widths, column, rem);
          // A preview may have left the frame at a width React never
          // rendered, so a commit that changes no prop wouldn't clear it.
          if (frame) paint(frame, styleOf(next));
          commit(next);
        }}
      />
    ),
  };
}

/**
 * The grab handle on a heading's right edge. Drag to resize the column,
 * double-click to put it back; with focus, the arrow keys widen and narrow
 * it and Delete puts it back.
 *
 * While dragging, the width is written straight onto the grid's frame so the
 * sheet doesn't re-render on every pixel; it is saved when the drag ends.
 */
function ColumnResizer({
  label,
  width,
  onPreview,
  onRevert,
  onCommit,
}: {
  label: string;
  /** The width set by hand, in rem, if any. */
  width: number | undefined;
  onPreview: (frame: HTMLElement, rem: number) => void;
  /** Puts the frame back to the saved widths after a cancelled drag. */
  onRevert: (frame: HTMLElement) => void;
  onCommit: (frame: HTMLElement | null, rem: number | null) => void;
}) {
  const drag = useRef<{
    frame: HTMLElement;
    startX: number;
    startPx: number;
    rootPx: number;
    rem: number;
    /** Whether the grid was previewed at a new width. */
    moved: boolean;
  } | null>(null);

  const frameOf = (handle: HTMLElement) =>
    handle.closest<HTMLElement>(`[${FRAME_ATTR}]`);

  /** Ends a drag that didn't finish with a pointer up, undoing its preview. */
  function cancel() {
    const state = drag.current;
    drag.current = null;
    if (state?.moved) onRevert(state.frame);
  }

  /** The column's width now, in rem: as set, or as the grid laid it out. */
  function currentRem(handle: HTMLElement): number {
    if (width !== undefined) return width;
    const cell = handle.parentElement;
    return cell ? cell.getBoundingClientRect().width / rootFontPx() : 8;
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter is a separator with a value, which <hr> can't be.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const handle = event.currentTarget;
        const frame = frameOf(handle);
        if (!frame) return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        const rootPx = rootFontPx();
        const startPx =
          handle.parentElement?.getBoundingClientRect().width ?? 0;
        drag.current = {
          frame,
          startX: event.clientX,
          startPx,
          rootPx,
          rem: startPx / rootPx,
          moved: false,
        };
      }}
      onPointerMove={(event) => {
        const state = drag.current;
        if (!state) return;
        const rem = clampWidth(
          (state.startPx + event.clientX - state.startX) / state.rootPx,
        );
        if (rem === state.rem) return;
        state.rem = rem;
        state.moved = true;
        onPreview(state.frame, rem);
      }}
      onPointerUp={(event) => {
        const state = drag.current;
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        // A click without a drag leaves the column as it was.
        if (state?.moved) {
          onCommit(state.frame, state.rem);
        }
      }}
      onPointerCancel={cancel}
      // Capture can be lost without a cancel (the handle unmounts, another
      // element takes it); after a pointer up `drag` is already cleared.
      onLostPointerCapture={cancel}
      onDoubleClick={(event) => onCommit(frameOf(event.currentTarget), null)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 2 : 0.5;
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          const delta = event.key === "ArrowRight" ? step : -step;
          onCommit(
            frameOf(event.currentTarget),
            currentRem(event.currentTarget) + delta,
          );
        } else if (event.key === "Delete" || event.key === "Backspace") {
          event.preventDefault();
          onCommit(frameOf(event.currentTarget), null);
        }
      }}
      className={cn(
        "absolute inset-y-0 -right-1.5 z-10 hidden w-3 cursor-col-resize touch-none select-none outline-none lg:block",
        "after:absolute after:inset-y-1.5 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:bg-primary after:opacity-0 after:transition-opacity",
        "hover:after:opacity-60 focus-visible:after:opacity-100 active:after:opacity-100",
      )}
    />
  );
}
