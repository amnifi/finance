"use client";

import {
  CalendarSearch,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState, useTransition } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { describeMailGroup, parseMailGroup } from "@/lib/finance/mail-query";
import type {
  StatementListItem,
  StatementSourceView,
} from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import {
  checkOlderStatements,
  removeStatementSource,
  saveStatementSource,
} from "../mail/statement-actions";
import { FormDialog, SelectField } from "./form-dialog";
import { NEW_STATEMENT_RULE_HREF, statementRuleHref } from "./mail-tabs";
import { RefreshWhileReading } from "./statement-list";
import {
  attempt,
  isReading,
  lastCheckedText,
  monthOptions,
  startNotice,
  watchAfterSave,
} from "./statement-view";
import { useNeighbourFocus } from "./use-neighbour-focus";

/** How long to look for a started check's first statement. */
const WATCH_MS = 60_000;

/** A rule as its row shows it. */
export type StatementSourceRow = Omit<StatementSourceView, "lastCheckedAt"> & {
  /** Formatted on the server, in the finance zone. */
  lastChecked: string | null;
};

/** Which mail carries statements, whose they are and what opens them. */
export function StatementSources({
  sources,
  today,
  statements,
  checking,
}: {
  sources: StatementSourceRow[];
  /** The statements listed below, to refresh while one is being read. */
  statements: Pick<StatementListItem, "id" | "status" | "mailboxRemoved">[];
  /** Today in India, `YYYY-MM-DD`. */
  today: string;
  /** A rule was just saved, and its check has started. */
  checking: boolean;
}) {
  const { root, removing } = useNeighbourFocus(sources.map((s) => s.id));
  // A check just started has no row yet, so look for one for a while.
  const [checks, setChecks] = useState(checking ? 1 : 0);
  const [watching, setWatching] = useState(false);
  useEffect(() => {
    if (checks === 0) return;
    setWatching(true);
    const timer = window.setTimeout(() => setWatching(false), WATCH_MS);
    return () => window.clearTimeout(timer);
  }, [checks]);
  const watch = () => setChecks((n) => n + 1);
  const reading = statements.filter(isReading).length;
  // Once a row is being read, the usual refresh takes over.
  useEffect(() => {
    if (reading > 0) setWatching(false);
  }, [reading]);

  return (
    <section ref={root} aria-labelledby="statement-rules" className="space-y-2">
      <RefreshWhileReading statements={statements} watching={watching} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="statement-rules" className="text-base font-semibold">
          Statement rules
        </h2>
        <Link
          href={NEW_STATEMENT_RULE_HREF}
          data-fallback=""
          className={cn(
            buttonVariants({ variant: "outline" }),
            "gap-1.5 pointer-coarse:min-h-11",
          )}
        >
          <Plus />
          New rule
        </Link>
      </div>
      {sources.length === 0 ? (
        <p className="text-sm text-muted-foreground text-pretty">
          No rules yet. A rule says which bank emails carry your statement PDFs.
        </p>
      ) : (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {sources.map((source) => (
            <SourceRow
              key={source.id}
              source={source}
              today={today}
              onChecked={watch}
              onRemove={() => removing(source.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function SourceRow({
  source,
  today,
  onChecked,
  onRemove,
}: {
  source: StatementSourceRow;
  today: string;
  onChecked: () => void;
  onRemove: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const { name } = source;
  const group = parseMailGroup(source.conditions);

  function toggle(enabled: boolean) {
    startTransition(async () => {
      const result = await attempt(() =>
        saveStatementSource({ id: source.id, enabled }),
      );
      if (!result.ok) {
        toast.add({ type: "error", title: result.error });
        return;
      }
      if (watchAfterSave(enabled, result.data.started)) onChecked();
      const notice = startNotice("rule", result.data.started, enabled);
      toast.add({
        type: notice ? "info" : "success",
        title: enabled ? "Rule turned on" : "Rule turned off",
        description: notice ?? undefined,
        timeout: notice ? 10_000 : undefined,
      });
    });
  }

  return (
    <li data-row={source.id} className="space-y-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-semibold wrap-anywhere">{name}</p>
          {group ? (
            <p className="line-clamp-3 text-xs text-muted-foreground wrap-anywhere">
              {describeMailGroup(group)}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {[
              source.accountName
                ? [
                    source.accountName,
                    source.accountLast4 && `··${source.accountLast4}`,
                  ]
                    .filter(Boolean)
                    .join(" ")
                : "Account found from the statement",
              source.secretName
                ? `Secret: ${source.secretName}`
                : "No password",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="text-xs text-muted-foreground">
            {lastCheckedText(source.lastChecked)}
          </p>
          {source.lastError ? (
            <p className="flex items-start gap-1.5 text-xs font-medium text-destructive">
              <TriangleAlert
                aria-hidden="true"
                className="mt-px size-3.5 shrink-0"
              />
              <span className="min-w-0 wrap-anywhere">
                <span className="sr-only">Problem: </span>
                {source.lastError}
              </span>
            </p>
          ) : null}
        </div>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control. */}
        <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-11">
          {source.enabled ? "On" : "Off"}
          <Switch
            aria-label={`Read statements for ${name}`}
            checked={source.enabled}
            disabled={pending}
            onCheckedChange={toggle}
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {source.enabled ? (
          <CheckOlderDialog
            source={source}
            today={today}
            onChecked={onChecked}
          />
        ) : null}
        <Link
          href={statementRuleHref(source.id)}
          aria-label={`Edit ${name}`}
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "gap-1.5 pointer-coarse:min-h-11",
          )}
        >
          <Pencil />
          Edit
        </Link>
        <ConfirmDialog
          trigger={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Delete ${name}`}
              className="gap-1.5 text-destructive"
            >
              <Trash2 />
              Delete
            </Button>
          }
          tone="destructive"
          title={<span className="wrap-anywhere">Delete “{name}”?</span>}
          description="Finance stops reading statements for this rule. The statements already read stay."
          confirmLabel="Delete"
          successMessage="Rule deleted"
          action={() => {
            onRemove();
            return attempt(() => removeStatementSource(source.id));
          }}
        />
      </div>
    </li>
  );
}

function CheckOlderDialog({
  source,
  today,
  onChecked,
}: {
  source: StatementSourceRow;
  today: string;
  onChecked: () => void;
}) {
  const id = useId();
  const months = monthOptions(today);
  return (
    <FormDialog
      trigger={
        <Button
          variant="outline"
          size="sm"
          aria-label={`Check older statements for ${source.name}`}
          className="gap-1.5"
        >
          <CalendarSearch />
          Check older statements
        </Button>
      }
      icon={CalendarSearch}
      tone="indigo"
      title="Check older statements"
      description="It runs in the background and reads 24 statements at a time, so you may need to run it again."
      submitLabel="Start check"
      successMessage="Checking older statements in the background"
      action={async (formData) => {
        const result = await attempt(() =>
          checkOlderStatements({
            sourceId: source.id,
            sinceMonth: String(formData.get("sinceMonth") ?? ""),
          }),
        );
        if (result.ok) onChecked();
        return result;
      }}
    >
      <SelectField
        id={`${id}-month`}
        name="sinceMonth"
        label="Start from"
        defaultValue={months[2].value}
      >
        {months.map((month) => (
          <option key={month.value} value={month.value}>
            {month.label}
          </option>
        ))}
      </SelectField>
    </FormDialog>
  );
}
