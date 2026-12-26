"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export const MAIL_HREF = "/app/finance/mail" as Route;
export const RULES_HREF = "/app/finance/mail/rules" as Route;
export const NEW_RULE_HREF = "/app/finance/mail/rules/new" as Route;
export const STATEMENTS_HREF = "/app/finance/mail/statements" as Route;
export const NEW_STATEMENT_RULE_HREF =
  "/app/finance/mail/statements/rules/new" as Route;
export const SECRETS_HREF = "/app/finance/mail/secrets" as Route;
export const HISTORY_HREF = "/app/finance/mail/history" as Route;
export const PROBLEMS_HREF = "/app/finance/mail/history?show=problems" as Route;

export function ruleHref(id: string): Route {
  return `/app/finance/mail/rules/${encodeURIComponent(id)}` as Route;
}

export function statementHref(id: string): Route {
  return `${STATEMENTS_HREF}/${encodeURIComponent(id)}` as Route;
}

export function statementRuleHref(id: string): Route {
  return `${STATEMENTS_HREF}/rules/${encodeURIComponent(id)}` as Route;
}

const TABS = [
  { label: "Overview", href: MAIL_HREF },
  { label: "Rules", href: RULES_HREF },
  { label: "Statements", href: STATEMENTS_HREF },
  { label: "Secrets", href: SECRETS_HREF },
  { label: "History", href: HISTORY_HREF },
] as const;

/** Mail's pages. Real links, so the back button moves between them. */
export function MailTabs() {
  const pathname = usePathname();
  const box = useRef<HTMLDivElement>(null);

  // Sideways only: `scrollIntoView` could move the page up or down too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page, another active tab.
  useEffect(() => {
    const row = box.current;
    const tab = row?.querySelector<HTMLElement>("[aria-current]");
    if (!row || !tab) return;
    row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
  }, [pathname]);

  return (
    <nav aria-label="Mail">
      <div
        ref={box}
        className="relative flex gap-1 overflow-x-auto rounded-xl border border-border/70 bg-muted/70 p-1 sm:max-w-lg"
      >
        {TABS.map((tab) => {
          // A statement's own page belongs to its tab.
          const active =
            pathname === tab.href ||
            (tab.href === STATEMENTS_HREF &&
              pathname.startsWith(`${STATEMENTS_HREF}/`));
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-8 flex-auto shrink-0 items-center justify-center rounded-lg border border-transparent px-3 text-xs font-semibold transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 pointer-coarse:min-h-11",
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
