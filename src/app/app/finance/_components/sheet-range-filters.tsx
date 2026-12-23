"use client";

import { CalendarDays, ChevronDown } from "lucide-react";
import { useState } from "react";
import type { DateRange } from "react-day-picker";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { addDays, formatDay, monthLabel } from "@/lib/finance/cycle";
import { amountBounds, amountFilterText } from "@/lib/finance/sheet-query";
import { cn } from "@/lib/utils";

/** The sheet's date window: a pay cycle, a calendar month, or a day range. */
export type DateWindow = {
  cycle?: string;
  month?: string;
  /** First day, `YYYY-MM-DD`, inclusive. */
  from?: string;
  /** Last day, `YYYY-MM-DD`, inclusive. */
  until?: string;
};

const NO_WINDOW: Required<Record<keyof DateWindow, undefined>> = {
  cycle: undefined,
  month: undefined,
  from: undefined,
  until: undefined,
};

const shortMonth = new Intl.DateTimeFormat("en-IN", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});

function monthShort(month: string): string {
  return shortMonth.format(new Date(`${month}-15T12:00:00Z`));
}

function previousMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return m === 1
    ? `${year - 1}-12`
    : `${year}-${String(m - 1).padStart(2, "0")}`;
}

/** A calendar day in the browser's own zone, which the picker works in. */
function toDate(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function toDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** What the date filter's button says for a window. */
export function dateWindowLabel(window: DateWindow): string {
  if (window.cycle) return `${monthShort(window.cycle)} cycle`;
  if (window.month) return monthShort(window.month);
  const { from, until } = window;
  if (from && until) {
    return from === until
      ? formatDay(from)
      : `${formatDay(from)} – ${formatDay(until)}`;
  }
  if (from) return `From ${formatDay(from)}`;
  if (until) return `To ${formatDay(until)}`;
  return "Any date";
}

const TRIGGER_CLASS = "flex items-center gap-1.5 text-left";

/**
 * The date filter: one press for a common window, older pay cycles and
 * months from a list, or any span of days on the calendar. Picking one kind
 * clears the others, so the sheet is only ever narrowed by one window.
 */
export function DateRangeFilter({
  id,
  value,
  cycles,
  today,
  className,
  onChange,
}: {
  id: string;
  value: DateWindow;
  /** Started cycles, newest first. */
  cycles: { month: string; label: string }[];
  today: string;
  className?: string;
  onChange: (next: DateWindow) => void;
}) {
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<DateRange | undefined>();
  const thisMonth = today.slice(0, 7);
  const set = Boolean(value.cycle || value.month || value.from || value.until);

  const presets: { label: string; window: DateWindow }[] = [
    ...(cycles[0]
      ? [{ label: "This cycle", window: { cycle: cycles[0].month } }]
      : []),
    ...(cycles[1]
      ? [{ label: "Last cycle", window: { cycle: cycles[1].month } }]
      : []),
    { label: "This month", window: { month: thisMonth } },
    { label: "Last month", window: { month: previousMonth(thisMonth) } },
    {
      label: "Last 7 days",
      window: { from: addDays(today, -6), until: today },
    },
    {
      label: "Last 30 days",
      window: { from: addDays(today, -29), until: today },
    },
    {
      label: "This year",
      window: { from: `${today.slice(0, 4)}-01-01`, until: today },
    },
  ];

  function choose(window: DateWindow) {
    onChange({ ...NO_WINDOW, ...window });
    setOpen(false);
  }

  function isCurrent(window: DateWindow) {
    return (
      (window.cycle ?? "") === (value.cycle ?? "") &&
      (window.month ?? "") === (value.month ?? "") &&
      (window.from ?? "") === (value.from ?? "") &&
      (window.until ?? "") === (value.until ?? "")
    );
  }

  const months: string[] = [];
  for (let m = thisMonth, i = 0; i < 24; i++, m = previousMonth(m)) {
    months.push(m);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        // The calendar opens on what is applied, not a half-picked span.
        if (next) {
          setRange(
            value.from || value.until
              ? {
                  from: toDate(value.from ?? value.until ?? today),
                  to: value.until ? toDate(value.until) : undefined,
                }
              : undefined,
          );
        }
      }}
    >
      <PopoverTrigger id={id} className={cn(className, TRIGGER_CLASS)}>
        <CalendarDays className="size-3.5 shrink-0 opacity-60" />
        <span className="min-w-0 flex-1 truncate">
          {dateWindowLabel(value)}
        </span>
        <ChevronDown className="size-3.5 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[min(19rem,calc(100vw-2rem))] gap-3 p-3"
      >
        <div className="grid grid-cols-2 gap-1.5">
          {presets.map((preset) => (
            <Button
              key={preset.label}
              type="button"
              size="sm"
              variant={isCurrent(preset.window) ? "default" : "outline"}
              className="h-10 text-xs lg:h-8"
              onClick={() => choose(preset.window)}
            >
              {preset.label}
            </Button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {cycles.length > 0 ? (
            <NativeSelect
              size="sm"
              aria-label="Pay cycle"
              className="w-full [&_select]:h-10 lg:[&_select]:h-8"
              value={value.cycle ?? ""}
              onChange={(e) =>
                e.target.value && choose({ cycle: e.target.value })
              }
            >
              <NativeSelectOption value="">Pay cycle…</NativeSelectOption>
              {cycles.map((c) => (
                <NativeSelectOption key={c.month} value={c.month}>
                  {c.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          ) : null}
          <NativeSelect
            size="sm"
            aria-label="Month"
            className={cn(
              "w-full [&_select]:h-10 lg:[&_select]:h-8",
              cycles.length === 0 && "col-span-2",
            )}
            value={value.month ?? ""}
            onChange={(e) =>
              e.target.value && choose({ month: e.target.value })
            }
          >
            <NativeSelectOption value="">Month…</NativeSelectOption>
            {months.map((m) => (
              <NativeSelectOption key={m} value={m}>
                {monthLabel(m)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>

        <div className="border-t pt-2">
          <Calendar
            mode="range"
            selected={range}
            onSelect={setRange}
            defaultMonth={range?.from ?? toDate(today)}
            weekStartsOn={1}
            className="mx-auto p-0 [--cell-size:--spacing(10)] lg:[--cell-size:--spacing(8)]"
          />
          <p
            aria-live="polite"
            className="text-pretty mt-1 text-center text-xs text-muted-foreground"
          >
            {range?.from
              ? range.to
                ? `${formatDay(toDay(range.from))} – ${formatDay(toDay(range.to))}`
                : `${formatDay(toDay(range.from))} – pick an end day`
              : "Pick a first and last day"}
          </p>
        </div>

        <div className="flex gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-10 flex-1 text-xs lg:h-8"
            disabled={!set && !range?.from}
            onClick={() => choose({})}
          >
            Clear
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-10 flex-1 text-xs lg:h-8"
            disabled={!range?.from}
            onClick={() =>
              range?.from &&
              choose({
                from: toDay(range.from),
                until: toDay(range.to ?? range.from),
              })
            }
          >
            Apply
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const AMOUNT_PRESETS: { label: string; min: string; max: string }[] = [
  { label: "Up to 100", min: "", max: "100" },
  { label: "100 – 1K", min: "100", max: "1000" },
  { label: "1K – 10K", min: "1000", max: "10000" },
  { label: "Over 10K", min: "10000", max: "" },
];

const compact = new Intl.NumberFormat("en-IN", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function short(rupees: string): string {
  const value = Number(rupees);
  return value >= 1000 ? compact.format(value) : rupees;
}

/** What the amount filter's button says. */
export function amountLabel(text: string | undefined): string {
  const { min, max } = amountBounds(text);
  if (min && max) {
    return min === max ? `₹${short(min)}` : `${short(min)} – ${short(max)}`;
  }
  if (min) return `≥ ${short(min)}`;
  if (max) return `≤ ${short(max)}`;
  return "Any";
}

/**
 * The amount filter: a minimum and a maximum in rupees, either left open,
 * with a few common bands one press away. It writes the same text a person
 * could type (`100-500`, `>=100`), so old links keep working.
 */
export function AmountRangeFilter({
  id,
  value,
  className,
  onChange,
}: {
  id: string;
  value: string | undefined;
  className?: string;
  onChange: (next: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ min: "", max: "" });
  const draftText = amountFilterText(draft.min, draft.max);

  function choose(next: string | undefined) {
    onChange(next);
    setOpen(false);
  }

  const field =
    "h-10 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-right text-sm tabular-nums shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/20 lg:h-8 lg:text-xs dark:bg-input/20";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setDraft(amountBounds(value));
      }}
    >
      <PopoverTrigger
        id={id}
        className={cn(className, TRIGGER_CLASS, "justify-end tabular-nums")}
      >
        <span className="min-w-0 truncate">{amountLabel(value)}</span>
        <ChevronDown className="size-3.5 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(17rem,calc(100vw-2rem))] gap-3 p-3"
      >
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            choose(draftText);
          }}
        >
          <div className="grid grid-cols-2 gap-1.5">
            {AMOUNT_PRESETS.map((preset) => (
              <Button
                key={preset.label}
                type="button"
                size="sm"
                variant={
                  value && value === amountFilterText(preset.min, preset.max)
                    ? "default"
                    : "outline"
                }
                className="h-10 text-xs lg:h-8"
                onClick={() => choose(amountFilterText(preset.min, preset.max))}
              >
                {preset.label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2 border-t pt-3">
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-muted-foreground">
                Min ₹
              </span>
              <input
                name="amountMin"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                value={draft.min}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, min: e.target.value }))
                }
                className={field}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-semibold text-muted-foreground">
                Max ₹
              </span>
              <input
                name="amountMax"
                inputMode="decimal"
                autoComplete="off"
                placeholder="No limit"
                value={draft.max}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, max: e.target.value }))
                }
                className={field}
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-10 flex-1 text-xs lg:h-8"
              disabled={!value && !draftText}
              onClick={() => choose(undefined)}
            >
              Clear
            </Button>
            <Button
              type="submit"
              size="sm"
              className="h-10 flex-1 text-xs lg:h-8"
              disabled={!draftText}
            >
              Apply
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}
