"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useState, useTransition } from "react";
import { AnimatedArrow } from "@/components/motiq/animated-icons";
import { DataRefreshState } from "@/components/motiq/data-refresh-state";
import { KpiNumberMorph } from "@/components/motiq/kpi-number-morph";
import { cn } from "@/lib/utils";

/** Kept for callers that still import it; nothing glows any more. */
export const SPOTLIGHT = "transparent";

/** A value shown from zero on the first paint, so the figure counts up to it. */
function useCountUp(value: number) {
  const [shown, setShown] = useState(0);
  useEffect(() => setShown(value), [value]);
  return shown;
}

/**
 * Rupees from an amount in minor units (paise), as `formatMoney` reads it,
 * with paise shown only when there are any.
 */
function rupees(minor: number) {
  return { value: minor / 100, decimals: minor % 100 === 0 ? 0 : 2 };
}

/**
 * A rupee figure that counts up on load and morphs between values after a
 * refresh. The tile chrome is stripped: the caller frames it.
 */
export function MoneyFigure({
  minor,
  label,
  className,
}: {
  /** The amount in minor units (paise). */
  minor: number;
  label?: string;
  className?: string;
}) {
  const { value, decimals } = rupees(minor);
  const shown = useCountUp(value);
  return (
    <KpiNumberMorph
      value={shown}
      label={label}
      currency="INR"
      locale="en-IN"
      decimals={decimals}
      durationMs={900}
      className={cn(
        // The label names the figure for screen readers; callers show their own.
        "rounded-none border-0 bg-transparent p-0 shadow-none @[16rem]/kpi:p-0 [&>span:first-child:not(:last-child)]:sr-only",
        className,
      )}
    />
  );
}

/**
 * One headline figure on a plain sheet: a label, the figure counting up, and
 * a caption for how it compares.
 */
export function KpiTile({
  label,
  minor,
  icon,
  caption,
  tone,
  className,
}: {
  label: string;
  /** The amount in minor units (paise). */
  minor: number;
  icon?: ReactNode;
  caption?: ReactNode;
  /** Colours the figure, e.g. red for a loss. */
  tone?: "negative";
  className?: string;
}) {
  const { value, decimals } = rupees(minor);
  const shown = useCountUp(value);
  return (
    <div
      className={cn(
        "surface flex min-w-0 flex-col rounded-2xl p-4 sm:p-5",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold text-muted-foreground">{label}</p>
        {icon}
      </div>
      <KpiNumberMorph
        value={shown}
        label={label}
        currency="INR"
        locale="en-IN"
        decimals={decimals}
        durationMs={900}
        className={cn(
          "mt-2 rounded-none border-0 bg-transparent p-0 shadow-none @[16rem]/kpi:p-0 [&>span:first-child]:sr-only [&>span]:text-2xl [&>span]:font-bold",
          tone === "negative" && "[&>span]:text-destructive",
        )}
      />
      {caption ? (
        <div className="mt-2 text-xs text-muted-foreground">{caption}</div>
      ) : null}
    </div>
  );
}

/**
 * When the figures were loaded, and a button to load them again. The page
 * renders on the server, so refreshing re-runs it in place with
 * `router.refresh()`: new transactions from mail automation show up without
 * a full reload.
 */
export function RefreshStatus({ loadedAt }: { loadedAt: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [now, setNow] = useState<number | undefined>(undefined);
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <DataRefreshState
      mode="compact"
      label="Finance figures"
      state={pending ? "refreshing" : "idle"}
      // Shown once the browser's clock is known, as "2m ago": an absolute
      // time would render in the server's zone and mismatch on hydration.
      lastUpdated={now === undefined ? null : loadedAt}
      now={now}
      onRefresh={() => startTransition(() => router.refresh())}
      // Motiq sizes its refresh button 32px; touch targets here are 44px.
      className="motiq min-h-11 sm:min-h-9 [&_button]:size-11 sm:[&_button]:size-8"
    />
  );
}

/** A link whose arrow nudges forward while it is hovered or focused. */
export function ArrowLink({
  href,
  children,
  className,
}: {
  href: Route;
  children: ReactNode;
  className?: string;
}) {
  const [active, setActive] = useState(false);
  return (
    <Link
      href={href}
      onPointerEnter={() => setActive(true)}
      onPointerLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      className={cn(
        "inline-flex min-h-11 items-center gap-1.5 text-xs font-medium hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md",
        className,
      )}
    >
      {children}
      <AnimatedArrow size={14} triggerOn={active ? "mount" : "none"} />
    </Link>
  );
}
