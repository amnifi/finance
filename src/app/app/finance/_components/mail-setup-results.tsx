"use client";

import type { Route } from "next";
import Link from "next/link";
import { StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import {
  type BankSuggestion,
  coveringRule,
  type DiscoveryKind,
  type DiscoveryResult,
  kindsOf,
  type RuleSenders,
} from "@/lib/finance/mail-discovery";
import { cn } from "@/lib/utils";
import { NEW_RULE_HREF, NEW_STATEMENT_RULE_HREF } from "./mail-links";
import { formatDate } from "./mail-results";

const KIND: Record<
  DiscoveryKind,
  { title: string; next: string; none: string; href: Route }
> = {
  alerts: {
    title: "Transaction alerts",
    next: "Once you save a rule, it takes matching emails from the last two days and new ones, in every connected Gmail account. Transactions wait for your review unless you choose otherwise.",
    none: "No bank alerts in the sample.",
    href: NEW_RULE_HREF,
  },
  statements: {
    title: "Statements",
    next: "On the next page you choose the account and the PDF password, if there is one. Once you save a rule, it reads statements from the last 5 days and new ones, in every connected Gmail account. Older ones are read only when you ask.",
    none: "No PDF statements in the sample.",
    href: NEW_STATEMENT_RULE_HREF,
  },
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What a look found, each with a way to its filled-in rule. */
export function SetupResults({
  found,
  rules,
  accountNames,
}: {
  found: DiscoveryResult;
  rules: RuleSenders;
  accountNames: Record<string, string>;
}) {
  const { suggestions, leftOut, sampled } = found;
  return (
    <section
      aria-labelledby="setup-results"
      className="surface space-y-5 rounded-2xl p-4 sm:p-5"
    >
      <div className="space-y-1">
        <h3
          id="setup-results"
          className="text-base font-semibold tracking-tight"
        >
          3. Choose what to set up
        </h3>
        <p
          className="text-sm text-muted-foreground text-pretty wrap-anywhere"
          role="status"
        >
          Looked at {plural(sampled, "email")} in {found.mailboxEmail}.
          {leftOut > 0 ? ` ${plural(leftOut, "other sender")} left out.` : ""} A
          bank missing here can still be added by hand.
        </p>
      </div>
      {suggestions.length > 0 && found.method === "wording" ? (
        <InlineAlert tone="info" title="Picked by wording, not by AI">
          {found.notice ? `${found.notice} ` : ""}These senders use words banks
          use, so shops may be among them. Check each one.
        </InlineAlert>
      ) : null}
      {kindsOf(found.goal).map((kind) => {
        const own = suggestions.filter((s) => s.kind === kind);
        const { title, next, none } = KIND[kind];
        return (
          <div key={kind} className="space-y-3">
            <div className="space-y-1">
              <h4 className="text-sm font-semibold">{title}</h4>
              <p className="text-xs text-muted-foreground text-pretty">
                {own.length > 0 ? next : none}
              </p>
            </div>
            {own.length > 0 ? (
              <ul className="space-y-3">
                {own.map((suggestion) => (
                  <Suggestion
                    key={suggestion.id}
                    suggestion={suggestion}
                    covered={coveringRule(suggestion, rules)}
                    account={
                      suggestion.accountId
                        ? (accountNames[suggestion.accountId] ?? null)
                        : null
                    }
                  />
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}

function Suggestion({
  suggestion: s,
  covered,
  account,
}: {
  suggestion: BankSuggestion;
  /** The rule that already names this sender. */
  covered: string | null;
  account: string | null;
}) {
  return (
    <li className="space-y-3 rounded-xl border border-border p-3 sm:p-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h5 className="min-w-0 text-sm font-semibold wrap-anywhere">
            {s.name}
          </h5>
          {covered ? <StatusPill tone="emerald">Has a rule</StatusPill> : null}
        </div>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {s.sender}
        </p>
      </div>
      {s.verified === false ? (
        <InlineAlert tone="warning" title="Gmail couldn’t verify this sender">
          The email may not be from this bank.{" "}
          {s.kind === "statements"
            ? "Statements from an unverified sender aren’t read."
            : "Set this up only if you’re sure."}
        </InlineAlert>
      ) : null}
      <div className="space-y-1.5">
        <p className="text-xs font-medium wrap-anywhere">{s.description}</p>
        <p className="text-xs text-muted-foreground">
          Matches {s.matched} of {plural(s.sampled, "sampled email")} from this
          sender
        </p>
      </div>
      <ul className="divide-y divide-border/70 rounded-lg bg-muted/40 px-3">
        {s.previews.map((mail) => (
          <li
            key={mail.id}
            className="flex items-baseline justify-between gap-3 py-2 text-xs"
          >
            <span className="min-w-0 wrap-anywhere">
              {mail.subject || "(no subject)"}
            </span>
            <time
              dateTime={mail.date}
              className="shrink-0 text-muted-foreground tabular-nums"
            >
              {formatDate(mail.date)}
            </time>
          </li>
        ))}
      </ul>
      {account ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">
          Looks to be for {account}. You can change that on the next page.
        </p>
      ) : null}
      {covered ? (
        <p className="text-xs text-muted-foreground text-pretty wrap-anywhere">
          Your rule “{covered}” already names this sender, so you may not need
          another.
        </p>
      ) : null}
      <Link
        href={
          `${KIND[s.kind].href}?prefill=${encodeURIComponent(s.prefill)}` as Route
        }
        prefetch={false}
        className={cn(
          buttonVariants({ variant: covered ? "outline" : "default" }),
          "min-h-11 w-full sm:w-auto",
        )}
      >
        Check and set up
      </Link>
    </li>
  );
}
