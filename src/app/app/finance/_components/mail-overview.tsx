"use client";

import {
  ChevronRight,
  ClipboardCheck,
  MailWarning,
  Plus,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { describeMailGroup, parseMailGroup } from "@/lib/finance/mail-query";
import { financeDayKey } from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import type { MailActivityRun } from "../mail/actions";
import {
  type ActivityFilter,
  firstLine,
  MailActivityRail,
  useDayKeys,
} from "./mail-activity";
import {
  AddMailboxButton,
  type MailAutomationSummary,
  type MailboxOption,
  MailIntro,
  MailStatusHeader,
} from "./mail-hero";
import { REVIEW_HREF } from "./mail-results";
import type { SavedQueryOption } from "./mail-saved-queries";

/**
 * The Mail page's first view: is the automation working, and what needs me?
 * Status, then the things only the owner can fix, then the rules and what the
 * automation has done. Searching is a second view the callbacks open.
 */
export function MailOverview({
  mailboxes,
  savedQueries,
  summary,
  runs,
  reviewCount,
  onSearch,
  onNewRule,
  onOpenRule,
}: {
  mailboxes: MailboxOption[];
  savedQueries: SavedQueryOption[];
  summary: MailAutomationSummary | null;
  runs: MailActivityRun[] | null;
  reviewCount: number;
  onSearch: () => void;
  onNewRule: () => void;
  onOpenRule: (id: string) => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const activityRef = useRef<HTMLElement>(null);
  const dayKeys = useDayKeys();

  if (mailboxes.length === 0) {
    return (
      <div className="space-y-4">
        <MailIntro />
        <div>
          <AddMailboxButton label="Connect Gmail" />
        </div>
      </div>
    );
  }

  const broken = mailboxes.filter((m) => m.status !== "active");
  const failed = summary?.failed ?? 0;
  const latest = runs?.[0] ?? null;
  const stopping = latest !== null && latest.outcome !== "ok";
  const needsYou =
    stopping || broken.length > 0 || failed > 0 || reviewCount > 0;
  const badRuns = runs?.filter((r) => r.outcome !== "ok").length ?? 0;
  const stopError = firstLine(latest?.error ?? null);
  const settingsFix =
    stopError !== null &&
    /api key|ai provider|provider|\bmodel\b/i.test(stopError);
  const autoRules = savedQueries.filter((q) => q.autoImport).length;

  function seeFailures() {
    setFilter("problems");
    activityRef.current?.scrollIntoView({ block: "start" });
  }

  return (
    <div className="space-y-6 pb-40 md:pb-0">
      <MailStatusHeader
        mailboxes={mailboxes}
        autoRules={autoRules}
        totalRules={savedQueries.length}
        summary={summary}
        latest={latest}
        onSearch={onSearch}
        onNewRule={onNewRule}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {needsYou ? (
          <section
            aria-labelledby="needs-you"
            className="space-y-2 lg:col-start-1"
          >
            <h2 id="needs-you" className="text-sm font-semibold text-balance">
              Needs you
            </h2>
            <ul className="space-y-2">
              {stopping ? (
                <NeedRow
                  tone="rose"
                  icon={TriangleAlert}
                  text={`Imports are stopping: ${stopError ?? "no details were recorded"}`}
                  secondary={`${badRuns} of the last ${runs?.length ?? 0} checks stopped early or failed`}
                  action={
                    <>
                      {settingsFix ? (
                        <Link
                          href="/app/admin/settings"
                          className={cn(
                            buttonVariants({
                              variant: "destructive",
                              size: "sm",
                            }),
                            "min-h-9 pointer-coarse:min-h-11",
                          )}
                        >
                          Open settings
                        </Link>
                      ) : null}
                      <Button
                        variant={settingsFix ? "ghost" : "destructive"}
                        size="sm"
                        className="pointer-coarse:min-h-11"
                        onClick={seeFailures}
                      >
                        See problems
                      </Button>
                    </>
                  }
                />
              ) : null}
              {broken.map((m) => (
                <NeedRow
                  key={m.id}
                  tone="rose"
                  icon={MailWarning}
                  text={`Reconnect ${m.email} — automation can’t read it`}
                  action={
                    <AddMailboxButton
                      label="Reconnect"
                      variant="destructive"
                      compact
                    />
                  }
                />
              ))}
              {failed > 0 ? (
                <NeedRow
                  tone="rose"
                  icon={TriangleAlert}
                  text={`${failed.toLocaleString("en-IN")} ${failed === 1 ? "email" : "emails"} couldn’t be imported in the last 30 days`}
                  action={
                    runs ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={seeFailures}
                      >
                        See failures
                      </Button>
                    ) : null
                  }
                />
              ) : null}
              {reviewCount > 0 ? (
                <NeedRow
                  tone="amber"
                  icon={ClipboardCheck}
                  text={`${reviewCount.toLocaleString("en-IN")} ${reviewCount === 1 ? "transaction" : "transactions"} waiting for review`}
                  action={
                    <a
                      href={REVIEW_HREF}
                      className={cn(
                        buttonVariants({ variant: "warning", size: "sm" }),
                        "min-h-9",
                      )}
                    >
                      Review
                    </a>
                  }
                />
              ) : null}
            </ul>
          </section>
        ) : null}

        <section
          aria-labelledby="mail-rules"
          className="space-y-2 lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start"
        >
          <h2 id="mail-rules" className="text-sm font-semibold text-balance">
            Rules
          </h2>
          {savedQueries.length === 0 ? (
            <div className="surface space-y-3 rounded-2xl p-4">
              <p className="text-sm text-muted-foreground text-pretty">
                No rules yet. A rule finds one kind of bank alert and can import
                it for you as it arrives.
              </p>
              <Button size="sm" className="gap-1.5" onClick={onNewRule}>
                <Plus />
                New rule
              </Button>
            </div>
          ) : (
            <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
              {savedQueries.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  runs={runs}
                  dayKeys={dayKeys}
                  onOpen={() => onOpenRule(rule.id)}
                />
              ))}
            </ul>
          )}
        </section>

        {runs ? (
          <section
            ref={activityRef}
            id="mail-activity"
            aria-labelledby="mail-activity-title"
            className="scroll-mt-20 space-y-2 lg:col-start-1"
          >
            <h2
              id="mail-activity-title"
              className="text-sm font-semibold text-balance"
            >
              Activity
            </h2>
            <div className="surface rounded-2xl p-4">
              <MailActivityRail
                runs={runs}
                filter={filter}
                onFilterChange={setFilter}
              />
            </div>
          </section>
        ) : null}
      </div>

      <Button
        variant="accent"
        className="fixed right-4 bottom-[calc(4.4rem+env(safe-area-inset-bottom))] z-30 h-12 gap-1.5 rounded-2xl px-5 shadow-lift md:hidden"
        onClick={onNewRule}
      >
        <Plus />
        New rule
      </Button>
    </div>
  );
}

function NeedRow({
  tone,
  icon,
  text,
  secondary,
  action,
}: {
  tone: "rose" | "amber";
  icon: typeof MailWarning;
  text: string;
  secondary?: string;
  action: React.ReactNode;
}) {
  return (
    <li
      className={cn(
        "flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border px-3 py-2",
        tone === "rose"
          ? "border-destructive/25 bg-destructive/5"
          : "border-warning/30 bg-warning/5",
      )}
    >
      <IconTile icon={icon} tone={tone} size="xs" />
      <div className="min-w-[12rem] flex-1">
        <p className="text-sm text-pretty">{text}</p>
        {secondary ? (
          <p className="text-xs text-muted-foreground text-pretty">
            {secondary}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-1">{action}</div>
    </li>
  );
}

/** What a rule did lately, from the automation log's per-rule counts. */
function lastActivity(
  ruleId: string,
  runs: MailActivityRun[],
  dayKeys: { today: string } | null,
): string {
  const today = dayKeys?.today ?? null;
  let todayCount = 0;
  let total = 0;
  for (const run of runs) {
    const q = run.queries.find((x) => x.queryId === ruleId);
    if (!q) continue;
    total += q.imported;
    if (today && financeDayKey(new Date(run.startedAt)) === today) {
      todayCount += q.imported;
    }
  }
  if (todayCount > 0) return `${todayCount} imported today`;
  if (total > 0) return `${total} imported in 30 days`;
  return "No matches yet";
}

function RuleRow({
  rule,
  runs,
  dayKeys,
  onOpen,
}: {
  rule: SavedQueryOption;
  runs: MailActivityRun[] | null;
  dayKeys: { today: string } | null;
  onOpen: () => void;
}) {
  const group = parseMailGroup(rule.conditions);
  const sentence = group ? describeMailGroup(group) : rule.gmailQuery;
  const chip = rule.autoImport
    ? rule.autoConfirm
      ? ({ tone: "emerald", label: "Auto-confirms" } as const)
      : ({ tone: "indigo", label: "Imports for review" } as const)
    : ({ tone: "slate", label: "Off" } as const);

  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="flex items-center gap-2">
            <span className="min-w-0 truncate text-sm font-semibold">
              {rule.name}
            </span>
            <StatusPill tone={chip.tone}>{chip.label}</StatusPill>
          </span>
          <span className="line-clamp-2 block text-xs text-muted-foreground">
            {sentence}
          </span>
          {runs ? (
            <span className="block text-xs text-foreground">
              {lastActivity(rule.id, runs, dayKeys)}
            </span>
          ) : null}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </button>
    </li>
  );
}
