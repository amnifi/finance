"use client";

import { CircleAlert, LoaderCircle, type LucideIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

/**
 * The bar a finance sheet shows while rows are ticked: how many, the actions
 * that apply to them, and a way out. It sits in the sheet's sticky footer
 * (`STICKY_FOOTER`), above the sheet's own bar, so on a phone the actions
 * sit under the thumb.
 */
/**
 * The footer a sheet's bars stack in, kept in view at the foot of the screen
 * and, on a phone, above the bottom nav.
 */
export const STICKY_FOOTER =
  "sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-10 space-y-2 md:bottom-3";

export function SelectionBar({
  count,
  noun,
  total,
  onSelectAll,
  onClear,
  error,
  children,
}: {
  count: number;
  noun: [one: string, many: string];
  /** How many could be selected; offers "Select all" until they are. */
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  /** Why the last action failed, shown beside the actions. */
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <>
      <div
        role="toolbar"
        aria-label="Actions for the selected rows"
        className="surface flex flex-col gap-2 rounded-2xl border-primary/30 p-2 sm:flex-row sm:items-center sm:gap-3 sm:p-3"
      >
        <div className="flex items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Clear the selection"
            className="size-11 shrink-0 sm:size-8"
            onClick={onClear}
          >
            <X className="size-4" />
          </Button>
          <p className="text-sm font-semibold tabular-nums" aria-live="polite">
            {count} {count === 1 ? noun[0] : noun[1]} selected
          </p>
          <span className="ml-auto flex sm:ml-1">
            {count < total ? (
              <Button
                type="button"
                size="sm"
                variant="link"
                className="h-11 px-2 text-xs sm:h-8"
                onClick={onSelectAll}
              >
                Select all {total}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="link"
              className="h-11 px-2 text-xs text-muted-foreground sm:h-8"
              onClick={onClear}
            >
              Unselect all
            </Button>
          </span>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">{children}</div>
      </div>
      {error ? (
        <p
          role="alert"
          className="surface flex items-center gap-1.5 rounded-2xl p-3 text-xs font-medium text-destructive"
        >
          <CircleAlert className="size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}
    </>
  );
}

/** One action in `SelectionBar`. Says how many rows it will touch. */
export function BulkButton({
  icon: Icon,
  label,
  count,
  pending,
  tone,
  onClick,
  disabled,
  ...props
}: {
  icon: LucideIcon;
  label: string;
  /** How many of the selected rows it applies to; hidden when all of them. */
  count?: number;
  pending?: boolean;
  tone?: "destructive";
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={disabled || pending || count === 0}
      onClick={onClick}
      className={cn(
        "flex-1 gap-1.5 text-xs sm:flex-none",
        tone === "destructive" &&
          "text-destructive hover:bg-destructive/10 hover:text-destructive",
      )}
      {...props}
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <Icon className="size-3.5" />
      )}
      {label}
      {count !== undefined ? (
        <span className="text-muted-foreground tabular-nums">{count}</span>
      ) : null}
    </Button>
  );
}

/** A tick box in a sheet: square-cornered, with an outline that shows (3:1). */
const CHECK_LOOK = "size-5 rounded-[5px] border-muted-foreground/80 lg:size-4";

/**
 * A row's tick box, with a 44px target on a phone. `label` names the row for
 * a screen reader.
 */
export function RowCheck({
  checked,
  onChange,
  label,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center lg:size-6",
        className,
      )}
    >
      <Checkbox
        checked={checked}
        onCheckedChange={(value) => onChange(value === true)}
        aria-label={label}
        className={CHECK_LOOK}
      />
    </span>
  );
}

/** "Select all" for a list: ticked, unticked, or part-ticked. */
export function SelectAll({
  selected,
  total,
  onChange,
  label = "Select all",
  boxOnly = false,
}: {
  selected: number;
  total: number;
  onChange: (all: boolean) => void;
  label?: string;
  /** Just the box, for a column heading; it keeps `label` for screen readers. */
  boxOnly?: boolean;
}) {
  if (total === 0) return null;
  const all = selected === total;
  return (
    <span className="inline-flex min-h-11 items-center gap-2 text-xs font-medium text-muted-foreground lg:min-h-7">
      <Checkbox
        aria-label={label}
        checked={all}
        indeterminate={selected > 0 && !all}
        onCheckedChange={() => onChange(!all)}
        // Part-ticked reads as a paler tick.
        className={cn(
          CHECK_LOOK,
          "data-indeterminate:border-primary data-indeterminate:bg-primary/45 data-indeterminate:text-primary-foreground",
        )}
      />
      {/* The box carries the name; the words widen what can be tapped. */}
      {boxOnly ? null : (
        <button
          type="button"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => onChange(!all)}
          className="hover:text-foreground"
        >
          {label}
        </button>
      )}
    </span>
  );
}
