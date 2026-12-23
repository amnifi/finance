"use client";

import { Ellipsis, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { cn } from "@/lib/utils";

const box =
  "inline-flex size-11 items-center justify-center rounded-[10px] border border-border bg-card text-muted-foreground shadow-soft outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40 sm:size-9";

/** "Updated just now" with a refresh button; a bare icon button on a phone. */
export function RefreshChip({ loadedAt }: { loadedAt: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const minutes = now === null ? 0 : Math.floor((now - loadedAt) / 60_000);
  const label =
    now === null
      ? "Refresh"
      : minutes < 1
        ? "Updated just now"
        : `Updated ${minutes}m ago`;
  return (
    <button
      type="button"
      onClick={() => startTransition(() => router.refresh())}
      aria-label={`${label}. Refresh`}
      className={cn(box, "gap-2 text-xs font-medium sm:w-auto sm:px-3")}
    >
      <RefreshCw className={cn("size-3.5", pending && "animate-spin")} />
      <span className="hidden sm:inline">{pending ? "Refreshing" : label}</span>
    </button>
  );
}

/**
 * The "..." menu of a cycle. Its panel stays mounted while closed, so the
 * dialogs its items open outlive the menu closing behind them.
 */
export function CycleMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const picked = (e: Event) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-menu-panel] button")) setOpen(false);
    };
    document.addEventListener("click", picked);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("click", picked);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label="Cycle options"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={box}
      >
        <Ellipsis className="size-4" />
      </button>
      <div
        hidden={!open}
        data-menu-panel=""
        className="absolute right-0 top-full z-30 mt-1.5 grid w-56 gap-0.5 rounded-xl border border-border bg-popover p-1 shadow-lift [&_button]:h-11 [&_button]:w-full [&_button]:justify-start [&_button]:rounded-lg [&_button]:px-3 [&_button]:text-sm"
      >
        {children}
      </div>
    </div>
  );
}
