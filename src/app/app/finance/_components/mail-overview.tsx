"use client";

import {
  CircleCheck,
  CirclePause,
  ClipboardCheck,
  FileLock2,
  FileWarning,
  Inbox,
  MailWarning,
  Plus,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import {
  isNotableRun,
  isProblemRun,
  mailHealth,
} from "@/lib/finance/mail-rule-mode";
import type { StatementProblem } from "@/lib/finance/statement-queries";
import type { MailActivityRun } from "../mail/actions";
import {
  ConnectGmailButton,
  MailAccounts,
  type MailboxOption,
} from "./mail-accounts";
import {
  counts,
  firstLine,
  OUTCOME,
  TRIGGER_LABEL,
  when,
} from "./mail-activity";
import { type FailedMailItem, FailedMailRows } from "./mail-failed";
import { NeedRow } from "./mail-need-row";
import { REVIEW_HREF } from "./mail-results";
import {
  HISTORY_HREF,
  NEW_RULE_HREF,
  PROBLEMS_HREF,
  RULES_HREF,
  statementHref,
} from "./mail-tabs";
import { overviewDetail } from "./statement-view";

const HEADLINE = {
  working: { title: "Working", icon: CircleCheck, tone: "text-success" },
  attention: {
    title: "Needs attention",
    icon: TriangleAlert,
    tone: "text-destructive",
  },
  off: {
    title: "Not turned on",
    icon: CirclePause,
    tone: "text-muted-foreground",
  },
} as const;

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}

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
  const HealthIcon = headline.icon;
  const broken = mailboxes.filter((m) => m.status !== "active");
  const stopError = firstLine(latest?.error ?? null);
  const settingsFix =
    stopError !== null &&
    /api key|ai provider|provider|\bmodel\b/i.test(stopError);
  const attentionCount =
    broken.length +
    Number(health.stopped) +
    Number(reviewCount > 0) +
    statements.length +
    failedMail.length +
    Number(rulesOn === 0);

  return (
    <div className="space-y-4">
      <section
        aria-label="Status"
        className="relative flex min-w-0 items-end overflow-hidden rounded-2xl border border-info/20 bg-linear-to-br from-card to-accent px-4 py-4 md:px-6 md:py-5"
      >
        <div className="relative z-10 min-w-0 flex-1 space-y-1">
          <p className="text-[2.125rem] leading-none font-semibold tracking-tight wrap-anywhere tabular-nums md:text-[2.5rem]">
            {imported.toLocaleString("en-IN")}
          </p>
          <h2 className="text-sm font-semibold">Transactions imported</h2>
          <p className="text-xs text-muted-foreground">
            Last 30 days · {count(rulesOn, "active rule", "active rules")}
          </p>
          <p className="flex items-start gap-1.5 pt-1 text-xs text-muted-foreground">
            <HealthIcon
              aria-hidden="true"
              className={`mt-px size-3.5 shrink-0 ${headline.tone}`}
            />
            <span>
              {headline.title} ·{" "}
              {lastChecked ? `Last checked ${lastChecked}` : "Not checked yet"}
            </span>
          </p>
        </div>
        <EnvelopeArt />
      </section>

      {attentionCount > 0 ? (
        <section aria-labelledby="needs-you">
          <h2
            id="needs-you"
            className="flex min-h-10 items-center gap-2 text-base font-semibold tracking-tight"
          >
            Needs attention
            <StatusPill
              tone="amber"
              className="border-transparent tracking-normal"
            >
              {attentionCount.toLocaleString("en-IN")}
            </StatusPill>
          </h2>
          <ul className="surface divide-y divide-border/70 rounded-2xl">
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
                href={settingsFix ? "/app/admin/settings" : PROBLEMS_HREF}
                action={settingsFix ? "Open settings" : "See problems"}
              />
            ) : null}
            {reviewCount > 0 ? (
              <NeedRow
                tone="indigo"
                icon={ClipboardCheck}
                text={`${count(reviewCount, "transaction", "transactions")} to review`}
                detail="Balances change only after you confirm them."
                href={REVIEW_HREF}
                action="Review"
              />
            ) : null}
            {statements.map((s) => (
              <NeedRow
                key={s.id}
                tone={
                  s.status === "needs_password" || s.status === "needs_account"
                    ? "amber"
                    : "rose"
                }
                icon={s.status === "needs_password" ? FileLock2 : FileWarning}
                text={`Couldn’t check “${s.accountHint ?? s.fileName}”`}
                detail={overviewDetail(s)}
                href={statementHref(s.id)}
                action={
                  s.status === "needs_password"
                    ? "Choose password"
                    : s.status === "needs_account"
                      ? "Choose account"
                      : "Open"
                }
              />
            ))}
            <FailedMailRows emails={failedMail} />
            {rulesOn === 0 ? (
              rulesTotal === 0 ? (
                <NeedRow
                  tone="indigo"
                  icon={Plus}
                  text="Make your first rule"
                  detail="A rule says which bank emails become transactions."
                  href={NEW_RULE_HREF}
                  action="New rule"
                />
              ) : (
                <NeedRow
                  tone="amber"
                  icon={CirclePause}
                  text="All your rules are off"
                  detail="Turn one on to import new bank emails."
                  href={RULES_HREF}
                  action="See rules"
                />
              )
            ) : null}
          </ul>
        </section>
      ) : null}

      <MailAccounts mailboxes={mailboxes} />
      <LatestActivity latest={latest} />
    </div>
  );
}

function LatestActivity({ latest }: { latest: MailActivityRun | null }) {
  const problem = latest !== null && isProblemRun(latest);
  const outcome = latest ? OUTCOME[latest.outcome] : undefined;
  return (
    <section aria-labelledby="latest-mail-activity">
      <div className="flex items-center justify-between gap-2">
        <h2
          id="latest-mail-activity"
          className="text-base font-semibold tracking-tight"
        >
          Latest activity
        </h2>
        <Link
          href={HISTORY_HREF}
          className={buttonVariants({
            variant: "ghost",
            size: "lg",
            className:
              "px-2 text-xs text-accent-foreground hover:bg-accent hover:text-accent-foreground",
          })}
        >
          View history
        </Link>
      </div>
      {latest ? (
        <ul className="surface rounded-2xl">
          <NeedRow
            icon={problem ? TriangleAlert : CircleCheck}
            tone={
              problem
                ? latest.outcome === "partial"
                  ? "amber"
                  : "rose"
                : "emerald"
            }
            text={
              latest.queries.length === 1
                ? latest.queries[0].name
                : (TRIGGER_LABEL[latest.trigger] ?? latest.trigger)
            }
            detail={
              <>
                {latest.outcome !== "ok" && outcome
                  ? `${outcome.label} · `
                  : ""}
                {counts(latest)} ·{" "}
                <time dateTime={latest.startedAt} suppressHydrationWarning>
                  {when(latest.startedAt)}
                </time>
              </>
            }
            {...(isNotableRun(latest)
              ? { href: `${HISTORY_HREF}#run-${latest.id}`, action: "Details" }
              : { href: undefined, action: undefined })}
          />
        </ul>
      ) : (
        <p className="surface rounded-2xl px-3 py-4 text-sm text-muted-foreground md:px-4">
          No mail checks have been recorded yet.
        </p>
      )}
    </section>
  );
}

function EnvelopeArt() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 180 140"
      fill="none"
      className="pointer-events-none -mr-1 -mb-3 w-24 shrink-0 md:mr-[3%] md:-mb-5 md:w-42"
    >
      <g transform="rotate(-9 92 77)">
        <rect
          x="36"
          y="46"
          width="108"
          height="77"
          rx="11"
          className="fill-info"
        />
        <rect
          x="48"
          y="22"
          width="84"
          height="82"
          rx="9"
          className="fill-card stroke-info/30"
        />
        <path
          d="M61 38h27M61 48h54M61 58h40"
          className="stroke-info/45"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <path
          d="M36 55l54 35 54-35v57q0 11-11 11H47q-11 0-11-11Z"
          className="fill-postbox/75"
        />
        <path
          d="M37 117l48-33q5-4 10 0l48 33q-2 6-10 6H47q-8 0-10-6"
          className="fill-postbox"
        />
        <circle
          cx="133"
          cy="39"
          r="17"
          className="fill-success stroke-card"
          strokeWidth="3"
        />
        <path
          d="M126 39l5 5 9-10"
          className="stroke-success-foreground"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>
      <path
        d="M18 37h14m-7-7v14m132 47h12m-6-6v12"
        className="stroke-info/65"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
