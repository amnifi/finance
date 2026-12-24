"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export const MAIL_HREF = "/app/finance/mail" as Route;
export const RULES_HREF = "/app/finance/mail/rules" as Route;
export const NEW_RULE_HREF = "/app/finance/mail/rules/new" as Route;
export const HISTORY_HREF = "/app/finance/mail/history" as Route;
export const PROBLEMS_HREF = "/app/finance/mail/history?show=problems" as Route;

export function ruleHref(id: string): Route {
  return `/app/finance/mail/rules/${encodeURIComponent(id)}` as Route;
}

const TABS = [
  { label: "Overview", href: MAIL_HREF },
  { label: "Rules", href: RULES_HREF },
  { label: "History", href: HISTORY_HREF },
] as const;

/** Mail's three pages. Real links, so the back button moves between them. */
export function MailTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Mail">
      <div className="grid max-w-md grid-cols-3 gap-1 rounded-xl border border-border/70 bg-muted/70 p-1">
        {TABS.map((tab) => {
          const active = pathname === tab.href;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-8 items-center justify-center rounded-lg border border-transparent px-3 text-xs font-semibold transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 pointer-coarse:min-h-11",
                active
                  ? "bg-card text-foreground shadow-soft dark:border-input"
                  : "text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
