"use client";

import {
  CalendarSearch,
  Mail,
  Pencil,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type {
  StatementListItem,
  StatementSourceView,
} from "@/lib/finance/statement-queries";
import {
  checkOlderStatements,
  removeStatementSource,
  saveStatementSource,
} from "../mail/statement-actions";
import type { AccountChoice } from "./account-select";
import {
  AccountField,
  FormDialog,
  SelectField,
  TextField,
} from "./form-dialog";
import { NEW_SECRET, type SecretOption, SecretPicker } from "./secret-form";
import { RefreshWhileReading } from "./statement-list";
import {
  attempt,
  isReading,
  lastCheckedText,
  monthOptions,
  sourceChanges,
  startNotice,
  watchAfterSave,
} from "./statement-view";
import { useNeighbourFocus } from "./use-neighbour-focus";

/** How long to look for a started check's first statement. */
const WATCH_MS = 60_000;

/** A sender as its row shows it. */
export type StatementSourceRow = Omit<StatementSourceView, "lastCheckedAt"> & {
  /** Formatted on the server, in the finance zone. */
  lastChecked: string | null;
};

type Choices = { accounts: AccountChoice[]; secrets: SecretOption[] };

/** Who sends statements, which account each is for and what opens them. */
export function StatementSources({
  sources,
  accounts,
  secrets,
  today,
  statements,
}: Choices & {
  sources: StatementSourceRow[];
  /** The statements listed below, to refresh while one is being read. */
  statements: Pick<StatementListItem, "id" | "status" | "mailboxRemoved">[];
  /** Today in India, `YYYY-MM-DD`. */
  today: string;
}) {
  const { root, removing } = useNeighbourFocus(sources.map((s) => s.id));
  // A check just started has no row yet, so look for one for a while.
  const [checks, setChecks] = useState(0);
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
    <section
      ref={root}
      aria-labelledby="statement-senders"
      className="space-y-2"
    >
      <RefreshWhileReading statements={statements} watching={watching} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="statement-senders" className="text-base font-semibold">
          Senders
        </h2>
        <SourceDialog
          accounts={accounts}
          secrets={secrets}
          onChecking={watch}
          trigger={
            <Button data-fallback="" variant="outline" className="gap-1.5">
              <Plus />
              Add sender
            </Button>
          }
        />
      </div>
      {sources.length === 0 ? (
        <p className="text-sm text-muted-foreground text-pretty">
          No senders yet. Add the address your bank sends statements from.
        </p>
      ) : (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {sources.map((source) => (
            <SourceRow
              key={source.id}
              source={source}
              accounts={accounts}
              secrets={secrets}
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
  accounts,
  secrets,
  today,
  onChecked,
  onRemove,
}: Choices & {
  source: StatementSourceRow;
  today: string;
  onChecked: () => void;
  onRemove: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const { sender } = source;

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
      const notice = startNotice("sender", result.data.started, enabled);
      toast.add({
        type: notice ? "info" : "success",
        title: enabled ? "Sender turned on" : "Sender turned off",
        description: notice ?? undefined,
        timeout: notice ? 10_000 : undefined,
      });
    });
  }

  return (
    <li data-row={source.id} className="space-y-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-semibold wrap-anywhere">{sender}</p>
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
              source.subjectWords && `Subject has “${source.subjectWords}”`,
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
            aria-label={`Read statements from ${sender}`}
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
        <SourceDialog
          onChecking={onChecked}
          source={source}
          accounts={accounts}
          secrets={secrets}
          trigger={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Edit ${sender}`}
              className="gap-1.5"
            >
              <Pencil />
              Edit
            </Button>
          }
        />
        <ConfirmDialog
          trigger={
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Delete ${sender}`}
              className="gap-1.5 text-destructive"
            >
              <Trash2 />
              Delete
            </Button>
          }
          tone="destructive"
          title={<span className="wrap-anywhere">Delete {sender}?</span>}
          description="Finance stops reading its statements. The statements already read stay."
          confirmLabel="Delete"
          successMessage="Sender deleted"
          action={() => {
            onRemove();
            return attempt(() => removeStatementSource(source.id));
          }}
        />
      </div>
    </li>
  );
}

function SourceDialog({
  trigger,
  source,
  accounts,
  secrets,
  onChecking,
}: Choices & {
  trigger: React.ReactElement;
  source?: StatementSourceRow;
  /** A save started a check, whose results are still to come. */
  onChecking: () => void;
}) {
  const enabled = source?.enabled ?? true;
  return (
    <FormDialog
      trigger={trigger}
      icon={Mail}
      tone="indigo"
      title={source ? "Edit sender" : "Add a sender"}
      description={
        enabled
          ? "The bank email that carries your statement PDF. Saving looks at the last 5 days only."
          : "The bank email that carries your statement PDF."
      }
      submitLabel={source ? "Save" : "Add sender"}
      successMessage={source ? "Sender saved" : "Sender added"}
      action={async (formData) => {
        const field = (name: string) => String(formData.get(name) ?? "");
        if (field("secretId") === NEW_SECRET) {
          return {
            ok: false,
            error: "Add the new secret first, or choose another.",
          };
        }
        const changes = sourceChanges(source ?? null, {
          sender: field("sender"),
          subjectWords: field("subjectWords"),
          accountId: field("accountId"),
          secretId: field("secretId"),
        });
        if (!changes) return { ok: true };
        const result = await attempt(() => saveStatementSource(changes));
        if (!result.ok) return result;
        const { started } = result.data;
        if (watchAfterSave(enabled, started)) onChecking();
        const notice = startNotice("sender", started, enabled);
        // One message: a second toast would sit behind the first.
        return { ok: true, notice: notice ?? undefined };
      }}
    >
      <SourceFields source={source} accounts={accounts} secrets={secrets} />
    </FormDialog>
  );
}

/** Mounted while the dialog is open, so each opening starts from the saved. */
function SourceFields({
  source,
  accounts,
  secrets,
}: Choices & { source?: StatementSourceRow }) {
  const id = useId();
  const [secretId, setSecretId] = useState(source?.secretId ?? "");
  return (
    <>
      <TextField
        id={`${id}-sender`}
        name="sender"
        label="From address or domain"
        placeholder="statements@example.com"
        defaultValue={source?.sender}
        inputMode="email"
        autoCapitalize="none"
        maxLength={254}
        required
      />
      <TextField
        id={`${id}-subject`}
        name="subjectWords"
        label="Subject words (optional)"
        hint="Only emails whose subject has these words."
        placeholder="statement"
        defaultValue={source?.subjectWords ?? ""}
        maxLength={100}
      />
      <AccountField
        id={`${id}-account`}
        name="accountId"
        label="Account"
        accounts={accounts}
        extra={[{ value: "", label: "Find it from the statement" }]}
        defaultValue={source?.accountId ?? ""}
      />
      <SecretPicker
        secrets={secrets}
        value={secretId}
        onChange={setSecretId}
        emptyLabel="No password"
      />
    </>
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
          aria-label={`Check older statements from ${source.sender}`}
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
