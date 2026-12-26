"use client";
import {
  ArrowRight,
  CircleCheck,
  ClipboardCheck,
  FileCheck2,
  FileWarning,
  Inbox,
  MailWarning,
  TriangleAlert,
  WandSparkles,
} from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import type { automationSummary } from "@/lib/finance/automation";
import {
  isNotableRun,
  isProblemRun,
  mailHealth,
} from "@/lib/finance/mail-rule-mode";
import type { MailActivityRun } from "../automation/actions";
import { ConnectGmailButton, type MailboxOption } from "./mail-accounts";
import {
  counts,
  firstLine,
  OUTCOME,
  TRIGGER_LABEL,
  when,
} from "./mail-activity";
import {
  HISTORY_HREF,
  IMPORTS_HREF,
  PROBLEMS_HREF,
  RULES_HREF,
  SETUP_HREF,
  STATEMENT_RULES_HREF,
  STATEMENTS_HREF,
  statementHref,
  statementRuleHref,
} from "./mail-links";
import { NeedRow } from "./mail-need-row";

function ruleState(total: number, on: number) {
  if (!total) return "Set up";
  if (!on) return "Paused";
  return on === 1 ? "1 active rule" : `${on} active rules`;
}
export function MailOverview({
  mailboxes,
  rulesOn,
  rulesTotal,
  imported,
  failedCount,
  statements,
  lastChecked,
  latest,
  reviewCount,
  sourceCount,
  sourcesOn,
  coverage,
}: {
  mailboxes: MailboxOption[];
  rulesOn: number;
  rulesTotal: number;
  imported: number;
  failedCount: number;
  statements: Awaited<ReturnType<typeof automationSummary>>["statements"];
  lastChecked: string | null;
  latest: MailActivityRun | null;
  reviewCount: number;
  sourceCount: number;
  sourcesOn: number;
  coverage: React.ReactNode;
}) {
  const broken = mailboxes.filter((m) => m.status !== "active");
  const { stopped } = mailHealth(mailboxes, rulesOn, latest);
  const setup = !rulesTotal && !sourceCount;
  const active = mailboxes.length > broken.length && rulesOn + sourcesOn > 0;
  const pending = statements.pending.filter((s) => s.state !== "processing");
  const processing = statements.pending.length - pending.length;
  const interrupted =
    stopped || broken.length > 0 || statements.ruleErrors.length > 0;
  const attention = interrupted || reviewCount || pending.length || failedCount;
  return (
    <div className="space-y-5">
      {setup || !mailboxes.length ? (
        <section className="space-y-3 rounded-2xl border bg-accent/50 p-5">
          <WandSparkles
            aria-hidden="true"
            className="size-6 text-accent-foreground"
          />
          <h2 className="text-xl font-semibold">
            {mailboxes.length
              ? "Choose what to automate"
              : "Connect Gmail to get started"}
          </h2>
          <p className="text-sm text-muted-foreground">
            Track payments from bank alerts, compare statements with your
            records, or do both. Gmail access is read-only.
          </p>
          {mailboxes.length ? (
            <Link
              className={buttonVariants({ size: "lg", className: "min-h-11" })}
              href={SETUP_HREF}
            >
              Start guided setup <ArrowRight />
            </Link>
          ) : (
            <ConnectGmailButton label="Connect Gmail" />
          )}
        </section>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
          <span className="inline-flex items-center gap-2 font-semibold">
            <span
              className={`size-2 rounded-full ${interrupted ? "bg-amber-500" : active ? "bg-success" : "bg-muted-foreground"}`}
            />
            {interrupted
              ? "Automation interrupted"
              : active
                ? "Automation enabled"
                : "Automation paused"}
          </span>
          <span className="text-xs text-muted-foreground">
            {lastChecked
              ? `Latest Gmail check ${lastChecked}`
              : "No Gmail check recorded"}
          </span>
        </div>
      )}
      {attention ? (
        <section className="space-y-2">
          <h2 className="font-semibold">Needs your attention</h2>
          <ul className="surface divide-y rounded-2xl">
            {broken.map((m) => (
              <NeedRow
                key={m.id}
                icon={MailWarning}
                tone="rose"
                text={m.email}
                detail="Gmail access expired. Reconnect to resume checks."
                action={
                  <ConnectGmailButton variant="outline" label="Reconnect" />
                }
              />
            ))}
            {stopped ? (
              <NeedRow
                icon={TriangleAlert}
                tone="rose"
                text="Import check interrupted"
                detail={
                  firstLine(latest?.error ?? null) ??
                  "See the latest check for details."
                }
                href={PROBLEMS_HREF}
                action="Inspect"
              />
            ) : null}
            {statements.ruleErrors.map((rule) => (
              <NeedRow
                key={rule.id}
                tone="rose"
                icon={TriangleAlert}
                text={`Couldn’t check ${rule.name}`}
                detail={firstLine(rule.error)}
                href={statementRuleHref(rule.id)}
                action="Check rule"
              />
            ))}
            {reviewCount ? (
              <NeedRow
                icon={ClipboardCheck}
                tone="indigo"
                text={
                  reviewCount +
                  " " +
                  (reviewCount === 1 ? "transaction" : "transactions") +
                  " to review"
                }
                detail="These bank alerts haven’t changed your balances."
                href={IMPORTS_HREF}
                action="Review"
              />
            ) : null}
            {pending.slice(0, 3).map((s) => (
              <NeedRow
                key={s.id}
                icon={FileWarning}
                tone={s.state === "blocked" ? "rose" : "amber"}
                text={s.title}
                detail={s.detail}
                href={statementHref(s.id)}
                action="Review"
              />
            ))}
            {pending.length > 3 ? (
              <NeedRow
                icon={FileWarning}
                tone="amber"
                text={`${pending.length - 3} more to review`}
                detail="See all outstanding statements."
                href={STATEMENTS_HREF}
                action="View"
              />
            ) : null}
            {failedCount ? (
              <NeedRow
                icon={MailWarning}
                tone="rose"
                text={
                  failedCount +
                  (failedCount === 1 ? " email" : " emails") +
                  " couldn’t be imported"
                }
                detail="Check the cause and retry or dismiss."
                href="/app/finance/automation/imports?view=failed"
                action="Inspect"
              />
            ) : null}
          </ul>
        </section>
      ) : active && !processing && lastChecked ? (
        <p className="flex items-center gap-2 rounded-xl bg-muted/50 p-3 text-sm">
          <CircleCheck className="size-5 shrink-0 text-success" />
          No pending reviews for imported alerts or received statements.
        </p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2">
        {[
          {
            title: "Transaction imports",
            icon: Inbox,
            href: IMPORTS_HREF,
            settings: RULES_HREF,
            total: rulesTotal,
            on: rulesOn,
            detail:
              imported.toLocaleString("en-IN") +
              " automatically imported in 30 days",
            action: "View imports",
          },
          {
            title: "Statement verification",
            icon: FileCheck2,
            href: STATEMENTS_HREF,
            settings: STATEMENT_RULES_HREF,
            total: sourceCount,
            on: sourcesOn,
            detail: statements.total
              ? `${statements.reconciled} of ${statements.total} reconciled${processing ? ` · ${processing} processing` : ""}`
              : "No statements to compare yet",
            action: "View statements",
          },
        ].map(
          ({
            title,
            icon: Icon,
            href,
            settings,
            total,
            on,
            detail,
            action,
          }) => (
            <section
              key={title}
              className="surface flex min-w-0 flex-col rounded-2xl px-4 pt-4 pb-1"
            >
              <h2 className="flex items-center gap-2 font-semibold">
                <Icon className="size-5 shrink-0 text-accent-foreground" />
                {title}
              </h2>
              <p className="grow pt-2 text-sm text-muted-foreground">
                {detail}
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-x-2 border-t text-xs">
                <Link
                  href={href}
                  className="inline-flex min-h-11 items-center gap-1 font-semibold text-accent-foreground"
                >
                  {action}
                  <ArrowRight className="size-4" />
                </Link>
                <Link
                  href={total ? settings : SETUP_HREF}
                  aria-label={`${title} · ${ruleState(total, on)}`}
                  className="inline-flex min-h-11 items-center text-muted-foreground hover:underline"
                >
                  {ruleState(total, on)}
                </Link>
              </div>
            </section>
          ),
        )}
      </div>
      {coverage}
      {latest ? <LatestActivity latest={latest} /> : null}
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
          Latest import activity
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
