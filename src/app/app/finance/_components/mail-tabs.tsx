"use client";
import {
  ArrowLeft,
  Files,
  Inbox,
  LayoutGrid,
  Plus,
  Settings,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  HISTORY_HREF,
  IMPORTS_HREF,
  MAIL_HREF,
  NEW_RULE_HREF,
  NEW_STATEMENT_RULE_HREF,
  RULES_HREF,
  SECRETS_HREF,
  SETTINGS_HREF,
  STATEMENT_RULES_HREF,
  STATEMENTS_HREF,
} from "./mail-links";

export * from "./mail-links";

const TABS = [
  { label: "Overview", href: MAIL_HREF, icon: LayoutGrid },
  { label: "Imports", href: IMPORTS_HREF, icon: Inbox },
  { label: "Statements", href: STATEMENTS_HREF, icon: Files },
];

export const mailActionClass =
  "min-h-11 gap-1.5 rounded-xl bg-postbox px-4 text-postbox-foreground hover:bg-postbox/90";

export function MailHeader({
  action,
  confirmLeave,
}: {
  action?: React.ReactNode;
  confirmLeave?: (destination: Route) => void;
}) {
  const path = usePathname();
  const settings = path === SETTINGS_HREF;
  const child =
    path.startsWith(`${SETTINGS_HREF}/`) ||
    [RULES_HREF, HISTORY_HREF, SECRETS_HREF].includes(path as Route);
  const source = path === STATEMENT_RULES_HREF;
  const guard = (href: Route) => (event: { preventDefault: () => void }) => {
    if (confirmLeave) {
      event.preventDefault();
      confirmLeave(href);
    }
  };
  return (
    <header className="space-y-3">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">
          Automation
        </h1>
        <Link
          href={SETTINGS_HREF}
          onNavigate={guard(SETTINGS_HREF)}
          aria-label="Automation settings"
          aria-current={settings ? "page" : undefined}
          className={cn(
            buttonVariants({
              variant: settings || child ? "outline" : "ghost",
            }),
            "size-11 rounded-xl",
          )}
        >
          <Settings aria-hidden="true" className="size-5" />
        </Link>
      </div>
      <nav
        aria-label="Automation"
        className="flex justify-between border-b sm:justify-start sm:gap-6"
      >
        {TABS.map(({ label, href, icon: Icon }) => {
          const active =
            path === href ||
            (href === STATEMENTS_HREF &&
              path.startsWith(`${href}/`) &&
              !path.startsWith(`${href}/rules/`));
          return (
            <Link
              key={href}
              href={href}
              onNavigate={guard(href)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 border-b-2 px-1 text-sm font-semibold",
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
      {child || action ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {child ? (
            <Link
              href={SETTINGS_HREF}
              onNavigate={guard(SETTINGS_HREF)}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium"
            >
              <ArrowLeft className="size-4" />
              Settings
            </Link>
          ) : null}
          {action ??
            (source || path === RULES_HREF ? (
              <Link
                href={source ? NEW_STATEMENT_RULE_HREF : NEW_RULE_HREF}
                className={cn(buttonVariants(), mailActionClass)}
              >
                <Plus />
                New rule
              </Link>
            ) : null)}
        </div>
      ) : null}
    </header>
  );
}
