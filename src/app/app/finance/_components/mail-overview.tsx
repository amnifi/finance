"use client";

import {
  CircleCheck,
  CirclePause,
  ClipboardCheck,
  FileWarning,
  Inbox,
  MailWarning,
  Plus,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { EmptyState, IconTile } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { mailHealth } from "@/lib/finance/mail-rule-mode";
import type { StatementProblem } from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import type { MailActivityRun } from "../mail/actions";
import {
  ConnectGmailButton,
  MailAccounts,
  type MailboxOption,
} from "./mail-accounts";
import { firstLine } from "./mail-activity";
import { type FailedMailItem, FailedMailRows } from "./mail-failed";
import { NeedRow } from "./mail-need-row";
import { REVIEW_HREF } from "./mail-results";
import {
  NEW_RULE_HREF,
  PROBLEMS_HREF,
  RULES_HREF,
  statementHref,
} from "./mail-tabs";

const HEADLINE = {
  working: { title: "Working", icon: CircleCheck, tone: "emerald" },
  attention: { title: "Needs attention", icon: TriangleAlert, tone: "rose" },
  off: { title: "Not turned on", icon: CirclePause, tone: "slate" },
} as const;

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}

/**
 * Mail's first page: are bank emails becoming transactions, and what needs
 * the owner? Each problem is listed once, beside the button that fixes it.
 */
export function MailOverview({
  mailboxes,
  rulesOn,
  rulesTotal,
  imported,
  failedMail,
  statements,
  lastChecked,
  latest,
  reviewCount,
}: {
  mailboxes: MailboxOption[];
  rulesOn: number;
  rulesTotal: number;
  /** Emails turned into transactions in 30 days. */
  imported: number;
  /** Emails still without a transaction and not dismissed. */
  failedMail: FailedMailItem[];
  /** Statements that wait on the owner. */
  statements: StatementProblem[];
  /** Formatted on the server, in the finance zone. */
  lastChecked: string | null;
  latest: MailActivityRun | null;
  reviewCount: number;
}) {
  if (mailboxes.length === 0) {
    return (
      <EmptyState
        icon={Inbox}
        title="Turn bank emails into transactions"
        description="Connect the Gmail account your bank writes to. Then make a rule that says which emails to use. Finance can only read mail, and you can remove it at any time."
        action={<ConnectGmailButton label="Connect Gmail" />}
      />
    );
  }

  const health = mailHealth(mailboxes, rulesOn, latest);
  const headline = HEADLINE[health.state];
  const broken = mailboxes.filter((m) => m.status !== "active");
  const stopError = firstLine(latest?.error ?? null);
  const settingsFix =
    stopError !== null &&
    /api key|ai provider|provider|\bmodel\b/i.test(stopError);
  const needsYou =
    health.stopped ||
    broken.length > 0 ||
    failedMail.length > 0 ||
    statements.length > 0 ||
    reviewCount > 0 ||
    rulesOn === 0;

  return (
    <div className="space-y-6">
      <section
        aria-label="Status"
        className="surface flex items-start gap-3 rounded-2xl p-4 sm:p-5"
      >
        <IconTile icon={headline.icon} tone={headline.tone} size="md" />
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-base font-semibold tracking-tight">
            {headline.title}
          </h2>
          <p className="text-sm text-pretty">
            {imported > 0
              ? `${count(imported, "email", "emails")} became transactions in the last 30 days.`
              : "No emails became transactions in the last 30 days."}
          </p>
          <p className="text-xs text-muted-foreground text-pretty">
            {lastChecked ? `Last checked ${lastChecked}` : "Not checked yet"}
          </p>
        </div>
      </section>

      {needsYou ? (
        <section aria-labelledby="needs-you" className="space-y-2">
          <h2 id="needs-you" className="text-base font-semibold">
            Needs your attention
          </h2>
          <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
            {broken.map((m) => (
              <NeedRow
                key={m.id}
                tone="rose"
                icon={MailWarning}
                text={`Finance can’t read ${m.email}`}
                detail="Connect it again to carry on importing."
                action={
                  <ConnectGmailButton label="Reconnect" variant="outline" />
                }
              />
            ))}
            {health.stopped ? (
              <NeedRow
                tone="rose"
                icon={TriangleAlert}
                text="The last check stopped before it finished"
                detail={stopError ?? "No reason was recorded."}
                action={
                  settingsFix ? (
                    <NeedLink href="/app/admin/settings">
                      Open settings
                    </NeedLink>
                  ) : (
                    <NeedLink href={PROBLEMS_HREF}>See problems</NeedLink>
                  )
                }
              />
            ) : null}
            <FailedMailRows emails={failedMail} />
            {statements.map((s) => (
              <NeedRow
                key={s.id}
                tone={
                  s.status === "needs_password" || s.status === "needs_account"
                    ? "amber"
                    : "rose"
                }
                icon={FileWarning}
                text={`Couldn’t check “${s.fileName}”`}
                detail={[s.error, s.fix, `From ${s.sender}.`]
                  .filter(Boolean)
                  .join(" ")}
                action={
                  <NeedLink href={statementHref(s.id)}>
                    {s.status === "needs_password"
                      ? "Choose password"
                      : s.status === "needs_account"
                        ? "Choose account"
                        : "Open"}
                  </NeedLink>
                }
              />
            ))}
            {rulesOn === 0 ? (
              rulesTotal === 0 ? (
                <NeedRow
                  tone="indigo"
                  icon={Plus}
                  text="Make your first rule"
                  detail="A rule says which bank emails become transactions."
                  action={<NeedLink href={NEW_RULE_HREF}>New rule</NeedLink>}
                />
              ) : (
                <NeedRow
                  tone="amber"
                  icon={CirclePause}
                  text="All your rules are off"
                  detail="Turn one on to import new bank emails."
                  action={<NeedLink href={RULES_HREF}>See rules</NeedLink>}
                />
              )
            ) : null}
            {reviewCount > 0 ? (
              <NeedRow
                tone="amber"
                icon={ClipboardCheck}
                text={`${count(reviewCount, "transaction", "transactions")} to review`}
                detail="Balances change only after you confirm them."
                action={<NeedLink href={REVIEW_HREF}>Review</NeedLink>}
              />
            ) : null}
          </ul>
        </section>
      ) : null}

      <MailAccounts mailboxes={mailboxes} />
    </div>
  );
}

function NeedLink({
  href,
  children,
}: {
  href: React.ComponentProps<typeof Link>["href"];
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={cn(
        buttonVariants({ variant: "outline" }),
        "pointer-coarse:min-h-11",
      )}
    >
      {children}
    </Link>
  );
}
