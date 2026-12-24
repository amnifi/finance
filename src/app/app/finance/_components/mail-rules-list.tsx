"use client";

import { ChevronRight, ListFilter, Plus } from "lucide-react";
import Link from "next/link";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import {
  type AiMailCondition,
  describeMailGroup,
  parseMailGroup,
} from "@/lib/finance/mail-query";
import { lastAdded, modeOf, type RuleMode } from "@/lib/finance/mail-rule-mode";
import { cn } from "@/lib/utils";
import type { MailActivityRun } from "../mail/actions";
import { when } from "./mail-activity";
import { NEW_RULE_HREF, ruleHref } from "./mail-tabs";

export type MailRuleOption = {
  id: string;
  name: string;
  conditions: AiMailCondition;
  gmailQuery: string;
  autoImport: boolean;
  autoConfirm: boolean;
};

export const MODE_LABEL: Record<
  RuleMode,
  { label: string; tone: "slate" | "indigo" | "emerald" }
> = {
  off: { label: "Off", tone: "slate" },
  review: { label: "Adds for review", tone: "indigo" },
  auto: { label: "Adds automatically", tone: "emerald" },
};

function NewRuleLink() {
  return (
    <Link
      href={NEW_RULE_HREF}
      className={cn(buttonVariants(), "gap-1.5 pointer-coarse:min-h-11")}
    >
      <Plus className="size-4" />
      New rule
    </Link>
  );
}

/** Every rule: what it finds, what it does with it, and when it last did. */
export function MailRulesList({
  rules,
  runs,
}: {
  rules: MailRuleOption[];
  runs: MailActivityRun[];
}) {
  if (rules.length === 0) {
    return (
      <EmptyState
        icon={ListFilter}
        title="No rules yet"
        description="A rule says which bank emails become transactions, such as debit alerts from HDFC."
        action={<NewRuleLink />}
      />
    );
  }
  return (
    <section aria-label="Rules" className="max-w-3xl space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-48 flex-1 text-sm text-muted-foreground text-pretty">
          Each rule says which bank emails become transactions.
        </p>
        <NewRuleLink />
      </div>
      <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
        {rules.map((rule) => {
          const group = parseMailGroup(rule.conditions);
          const mode = MODE_LABEL[modeOf(rule)];
          const added = lastAdded(rule.id, runs);
          return (
            <li key={rule.id}>
              <Link
                href={ruleHref(rule.id)}
                className="flex min-h-14 items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/30"
              >
                <span className="min-w-0 flex-1 space-y-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 truncate text-sm font-semibold">
                      {rule.name}
                    </span>
                    <StatusPill tone={mode.tone}>{mode.label}</StatusPill>
                  </span>
                  <span className="line-clamp-2 block text-xs break-words text-muted-foreground">
                    {group ? describeMailGroup(group) : rule.gmailQuery}
                  </span>
                  <span
                    className="block text-xs text-muted-foreground"
                    suppressHydrationWarning
                  >
                    {added
                      ? `Last added ${added.count} · ${when(added.startedAt)}`
                      : "Nothing added recently"}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-muted-foreground"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
