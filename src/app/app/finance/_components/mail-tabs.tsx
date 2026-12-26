"use client";

import {
  Files,
  History,
  KeyRound,
  LayoutGrid,
  ListFilter,
  Plus,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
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
  { label: "Overview", href: MAIL_HREF, icon: LayoutGrid },
  { label: "Rules", href: RULES_HREF, icon: ListFilter },
  { label: "Statements", href: STATEMENTS_HREF, icon: Files },
  { label: "Secrets", href: SECRETS_HREF, icon: KeyRound },
  { label: "History", href: HISTORY_HREF, icon: History },
] as const;

export const mailActionClass =
  "min-h-11 gap-1.5 rounded-xl bg-postbox px-4 text-postbox-foreground hover:bg-postbox/90";

export function MailHeader({
  action,
  confirmLeave,
}: {
  action?: React.ReactNode;
  confirmLeave?: (destination: Route) => void;
}) {
  const pathname = usePathname();
  const source = pathname === STATEMENTS_HREF;
  const create = source || pathname === RULES_HREF || pathname === MAIL_HREF;
  return (
    <header className="space-y-3">
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Mail</h1>
        {action ??
          (create ? (
            <Link
              href={source ? NEW_STATEMENT_RULE_HREF : NEW_RULE_HREF}
              className={cn(buttonVariants(), mailActionClass)}
            >
              <Plus aria-hidden="true" />
              {source ? "New source" : "New rule"}
            </Link>
          ) : null)}
      </div>
      <nav
        aria-label="Mail"
        className="flex justify-between overflow-x-auto border-b sm:justify-start sm:gap-5"
      >
        {TABS.map(({ label, href, icon: Icon }) => {
          const active =
            pathname === href ||
            (href !== MAIL_HREF && pathname.startsWith(`${href}/`));
          return (
            <Link
              key={href}
              href={href}
              onNavigate={(event) => {
                if (confirmLeave) {
                  event.preventDefault();
                  confirmLeave(href);
                }
              }}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 border-b-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-1 sm:text-sm",
                active
                  ? "border-current text-accent-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon aria-hidden="true" className="hidden size-4 sm:block" />
              {label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
