"use client";

import { ArrowLeft, Search } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import type { RulePrefill } from "@/lib/finance/mail-discovery";
import {
  type AiMailCondition,
  buildGmailQuery,
  type MailGroup,
  ruleSenders,
  senderNamed,
  toAiShape,
} from "@/lib/finance/mail-query";
import {
  parseStatementRule,
  statementSearch,
} from "@/lib/finance/statement-rule";
import { cn } from "@/lib/utils";
import { type MailSearchMessage, searchMail } from "../automation/actions";
import { saveStatementSource } from "../automation/statement-actions";
import type { AccountChoice } from "./account-select";
import { AccountField } from "./form-dialog";
import { ConnectGmailButton, type MailboxOption } from "./mail-accounts";
import { MailAiPrompt } from "./mail-ai-prompt";
import { MailQueryBuilder } from "./mail-query-builder";
import { displayName, formatDate } from "./mail-results";
import {
  Advanced,
  Ask,
  PrefillNotice,
  Step,
  startingQuery,
} from "./mail-rule-parts";
import {
  MailHeader,
  SETUP_HREF,
  STATEMENT_RULES_HREF,
  STATEMENTS_HREF,
} from "./mail-tabs";
import { NEW_SECRET, type SecretOption, SecretPicker } from "./secret-form";
import { attempt, ruleChanges, startNotice } from "./statement-view";

export type StatementRule = {
  id: string;
  name: string;
  conditions: AiMailCondition;
  accountId: string | null;
  secretId: string | null;
  enabled: boolean;
};

/**
 * A whole statement rule on one page: its name, which emails carry the
 * statement, a look at what that matches, and how to read the PDFs.
 */
export function StatementRuleEditor({
  rule,
  prefill = null,
  mailboxes,
  accounts,
  secrets,
  aiReady,
}: {
  /** Null for a new rule. */
  rule: StatementRule | null;
  /** What a new rule starts from when it comes from guided setup. */
  prefill?: RulePrefill | null;
  mailboxes: MailboxOption[];
  accounts: AccountChoice[];
  secrets: SecretOption[];
  aiReady: boolean;
}) {
  const router = useRouter();
  const nameId = useId();
  const accountFieldId = useId();
  // What was there on opening: a refresh mustn't move what edits compare to.
  const [before] = useState(rule);
  const back = prefill ? SETUP_HREF : STATEMENT_RULES_HREF;
  const [name, setName] = useState(rule?.name ?? prefill?.name ?? "");
  const [query, setQuery] = useState<MailGroup>(() =>
    startingQuery(rule?.conditions ?? prefill?.conditions),
  );
  const [accountId, setAccountId] = useState(
    rule?.accountId ?? prefill?.accountId ?? "",
  );
  const [secretId, setSecretId] = useState(rule?.secretId ?? "");
  const [saving, startSave] = useTransition();
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [destination, setDestination] = useState<Route | null>(null);
  const enabled = rule?.enabled ?? true;

  const changes = ruleChanges(before, {
    name,
    conditions: toAiShape(query),
    accountId,
    secretId,
  });
  const dirty =
    !saved &&
    (before
      ? changes !== null
      : Boolean(
          name.trim() || buildGmailQuery(query) || accountId || secretId,
        ));

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    setSaveError(null);
    if (!changes) return;
    if (!name.trim()) {
      setSaveError("Give the rule a name.");
      document.getElementById(nameId)?.focus();
      return;
    }
    const checked = parseStatementRule(toAiShape(query));
    if (!checked.ok) {
      setSaveError(checked.error);
      return;
    }
    if (secretId === NEW_SECRET) {
      setSaveError("Save the new password first, or choose another.");
      return;
    }
    startSave(async () => {
      const result = await attempt(() => saveStatementSource(changes));
      if (!result.ok) {
        setSaveError(result.error);
        return;
      }
      setSaved(true);
      const { started } = result.data;
      const notice = startNotice("rule", started, enabled);
      toast.add({
        type: notice ? "info" : "success",
        title: "Rule saved",
        description:
          notice ??
          (enabled
            ? "Checking the last 5 days of mail."
            : "It’s off, so it won’t read anything by itself."),
        timeout: notice ? 10_000 : undefined,
      });
      router.push(
        !prefill && enabled && started
          ? (`${STATEMENTS_HREF}?checking=1` as Route)
          : back,
      );
    });
  }

  return (
    <div className="space-y-5">
      <MailHeader confirmLeave={dirty ? setDestination : undefined} />
      <div className="space-y-4">
        <Link
          href={back}
          onNavigate={(event) => {
            if (!dirty) return;
            event.preventDefault();
            setDestination(back);
          }}
          className={cn(
            buttonVariants({ variant: "ghost" }),
            "-ml-2 min-h-11 gap-1.5 px-2",
          )}
        >
          <ArrowLeft />
          {prefill ? "Guided setup" : "Statement rules"}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">
            {before?.name ?? "New statement rule"}
          </h2>
          {dirty ? <StatusPill tone="amber">Not saved yet</StatusPill> : null}
        </div>
        {prefill && !saved ? <PrefillNotice /> : null}
        <div className="space-y-1.5">
          <Label htmlFor={nameId}>Rule name</Label>
          <Input
            id={nameId}
            name="rule-name"
            autoComplete="off"
            maxLength={60}
            placeholder="HDFC card statement"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="pointer-coarse:min-h-11"
          />
        </div>
      </div>

      <Step number={1} title="Which emails?">
        <p className="text-sm text-muted-foreground text-pretty">
          Only emails with a PDF are read, and only when Gmail confirms they
          came from an address or domain in a From condition.
        </p>
        <MailAiPrompt ready={aiReady} current={query} onQuery={setQuery} />
        <MailQueryBuilder value={query} onChange={setQuery} />
        <Advanced
          gmailQuery={buildGmailQuery(query) ? statementSearch(query) : ""}
          mailboxes={mailboxes}
        />
      </Step>

      <Step number={2} title="Check the matches">
        <StatementMatches query={query} mailboxes={mailboxes} />
      </Step>

      <Step number={3} title="How to read them">
        <AccountField
          id={accountFieldId}
          label="Account"
          accounts={accounts}
          extra={[{ value: "", label: "Find it from the statement" }]}
          value={accountId}
          onValueChange={setAccountId}
          hint={
            prefill?.accountId && accountId === prefill.accountId
              ? "Suggested from the bank’s name. If these emails carry statements for several accounts, choose “Find it from the statement”."
              : undefined
          }
        />
        <SecretPicker
          secrets={secrets}
          value={secretId}
          onChange={setSecretId}
          emptyLabel="No password"
          disabled={saving}
        />
        {enabled ? (
          <p className="text-xs text-muted-foreground text-pretty">
            Saving {before ? "" : "turns the rule on and "}looks at the last 5
            days in every connected Gmail account. Anything a statement adds to
            your books waits for your review. For earlier ones, use “Import
            previous statements” afterwards.
          </p>
        ) : null}
      </Step>

      <div role="alert">
        {saveError ? <InlineAlert tone="error">{saveError}</InlineAlert> : null}
      </div>
      <Button
        size="lg"
        className="min-h-11 w-full sm:w-auto"
        loading={saving}
        disabled={saving || saved || (before !== null && !dirty)}
        onClick={save}
      >
        {before && !dirty ? "Saved" : "Save rule"}
      </Button>

      <Ask
        open={destination !== null}
        onOpenChange={(open) => {
          if (!open) setDestination(null);
        }}
        title="Leave without saving?"
        body="Your changes to this rule will be lost."
        cancel="Stay here"
        action="Leave"
        onConfirm={() => {
          if (destination) router.push(destination);
        }}
      />
    </div>
  );
}

/** The address inside "Name <a@b>", as rules compare it. */
const addressOf = (from: string): string =>
  (from.match(/<([^<>]+)>\s*$/)?.[1] ?? from).trim().toLowerCase();

/** Shows which emails the conditions find. Looking reads no PDF. */
function StatementMatches({
  query,
  mailboxes,
}: {
  query: MailGroup;
  mailboxes: MailboxOption[];
}) {
  const active = mailboxes.filter((m) => m.status === "active");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const mailbox = active.find((m) => m.id === chosenId) ?? active[0] ?? null;
  const selectId = useId();
  const [found, setFound] = useState<{
    search: string;
    messages: MailSearchMessage[];
    next: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const search = useMemo(
    () => (buildGmailQuery(query) ? statementSearch(query) : ""),
    [query],
  );
  const senders = ruleSenders(query);

  if (!mailbox) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground text-pretty">
          Connect a Gmail account to see which emails match. Save the rule first
          if you want to keep it.
        </p>
        <ConnectGmailButton
          label={mailboxes.length > 0 ? "Reconnect Gmail" : "Connect Gmail"}
          variant="outline"
        />
      </div>
    );
  }

  const current = found?.search === search ? found : null;

  function run(pageToken: string | null) {
    if (!mailbox || !search) return;
    setError(null);
    startSearch(async () => {
      const result = await attempt(() =>
        searchMail({ mailboxId: mailbox.id, query: search, pageToken }),
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const { messages, nextPageToken } = result.data;
      setFound((previous) => ({
        search,
        messages:
          pageToken && previous
            ? [...previous.messages, ...messages]
            : messages,
        next: nextPageToken,
      }));
    });
  }

  return (
    <>
      <p className="text-sm text-muted-foreground text-pretty">
        Make sure the rule finds only your statements. Looking reads nothing in.
      </p>

      {active.length > 1 ? (
        <div className="space-y-1.5">
          <Label htmlFor={selectId}>Look in</Label>
          <NativeSelect
            id={selectId}
            className="w-full sm:w-80"
            value={mailbox.id}
            disabled={searching}
            onChange={(event) => {
              setChosenId(event.target.value);
              setFound(null);
              setError(null);
            }}
          >
            {active.map((m) => (
              <option key={m.id} value={m.id}>
                {m.email}
              </option>
            ))}
          </NativeSelect>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          variant="outline"
          className="min-h-11 w-full gap-1.5 sm:w-auto"
          loading={searching && !current}
          disabled={!search || searching}
          onClick={() => run(null)}
        >
          <Search className="size-4" />
          {found ? "Check again" : "Show matching emails"}
        </Button>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {!search
            ? "Fill in a condition in step 1 first."
            : found && !current
              ? "You changed the conditions. Check again."
              : current
                ? current.messages.length === 0
                  ? "No emails with a PDF match."
                  : `${current.messages.length}${current.next ? "+" : ""} ${
                      current.messages.length === 1 && !current.next
                        ? "email"
                        : "emails"
                    } with a PDF`
                : ""}
        </p>
      </div>

      <div role="alert">
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      </div>

      {current && current.messages.length > 0 ? (
        <>
          <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
            {current.messages.map((message) => (
              <li key={message.id} className="space-y-0.5 px-3 py-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="min-w-0 truncate text-sm font-medium">
                    {displayName(message.from) || "(unknown sender)"}
                  </p>
                  <time
                    dateTime={message.date}
                    className="shrink-0 text-xs text-muted-foreground tabular-nums"
                  >
                    {formatDate(message.date)}
                  </time>
                </div>
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {message.subject || "(no subject)"}
                </p>
                {senderNamed(addressOf(message.from), senders) ? null : (
                  <p className="text-xs font-medium text-destructive wrap-anywhere">
                    Won’t be read: {addressOf(message.from)} isn’t in a From
                    condition.
                  </p>
                )}
              </li>
            ))}
          </ul>
          {current.next ? (
            <Button
              variant="outline"
              className="min-h-11 w-full sm:w-auto"
              loading={searching}
              disabled={searching}
              onClick={() => run(current.next)}
            >
              Show more
            </Button>
          ) : null}
        </>
      ) : searching && !current ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full rounded-xl" />
          ))}
        </div>
      ) : null}
    </>
  );
}
