"use client";

import {
  ArrowLeft,
  ChevronDown,
  ExternalLink,
  Search,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import type { MailImportResult } from "@/lib/finance/mail-importer";
import type { MailImportState } from "@/lib/finance/mail-queries";
import {
  buildGmailQuery,
  type MailGroup,
  newRule,
  parseMailGroup,
  ruleSenders,
  toAiShape,
} from "@/lib/finance/mail-query";
import {
  modeOf,
  type RuleMode,
  ruleSaveSteps,
} from "@/lib/finance/mail-rule-mode";
import { cn } from "@/lib/utils";
import {
  deleteMailQuery,
  importMailTransactions,
  type MailSearchMessage,
  saveMailQuery,
  searchMail,
  setMailQueryAutomation,
} from "../mail/actions";
import { ConnectGmailButton, type MailboxOption } from "./mail-accounts";
import { MailAiPrompt } from "./mail-ai-prompt";
import { MailMessageSheet } from "./mail-message-sheet";
import { MailQueryBuilder } from "./mail-query-builder";
import { describeImport, MailResults, REVIEW_HREF } from "./mail-results";
import { type MailRuleOption, MODE_LABEL } from "./mail-rules-list";
import { RULES_HREF } from "./mail-tabs";

const MODES: { mode: RuleMode; detail: string }[] = [
  { mode: "off", detail: "Keeps the rule but imports nothing by itself." },
  {
    mode: "review",
    detail:
      "New emails become transactions that wait for you. Balances change only after you confirm them.",
  },
  {
    mode: "auto",
    detail:
      "New emails become confirmed transactions and change your balances straight away. Anything doubtful still waits for review.",
  },
];

const NEEDS_SENDER =
  "To add automatically, step 1 needs a From condition with your bank’s address or domain, such as hdfcbank.net. Without one, anyone’s email could change your balances.";

function startingQuery(rule: MailRuleOption | null): MailGroup {
  const group = rule ? parseMailGroup(rule.conditions) : null;
  return group
    ? { ...group, id: "root" }
    : { type: "group", id: "root", combinator: "and", children: [newRule()] };
}

/**
 * A whole rule on one page: its name, which emails it takes, a look at what
 * that matches, and what happens to new ones. One Save stores all of it.
 */
export function MailRuleEditor({
  rule,
  mailboxes,
  aiReady,
}: {
  /** Null for a new rule. */
  rule: MailRuleOption | null;
  mailboxes: MailboxOption[];
  aiReady: boolean;
}) {
  const router = useRouter();
  const nameId = useId();
  const [name, setName] = useState(rule?.name ?? "");
  const [query, setQuery] = useState<MailGroup>(() => startingQuery(rule));
  const [mode, setMode] = useState<RuleMode>(rule ? modeOf(rule) : "review");
  const gmailQuery = useMemo(() => buildGmailQuery(query), [query]);
  /** What is stored, to tell what a save still has to write. */
  const [saved, setSaved] = useState(() => ({
    id: rule?.id ?? null,
    name: rule?.name ?? "",
    gmailQuery: rule ? buildGmailQuery(startingQuery(rule)) : "",
    mode: rule ? modeOf(rule) : ("off" as RuleMode),
  }));
  const [saving, startSave] = useTransition();
  const [saveError, setSaveError] = useState<string | null>(null);
  const [askingAuto, setAskingAuto] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const trimmed = name.replace(/\s+/g, " ").trim();
  const contentChanged =
    trimmed !== saved.name || gmailQuery !== saved.gmailQuery;
  // A new rule's preselected mode is not an edit worth warning about.
  const dirty = contentChanged || (saved.id !== null && mode !== saved.mode);
  const hasSender = ruleSenders(query).length > 0;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    setSaveError(null);
    if (!trimmed) {
      setSaveError("Give the rule a name.");
      document.getElementById(nameId)?.focus();
      return;
    }
    if (!gmailQuery) {
      setSaveError("Fill in at least one condition in step 1.");
      return;
    }
    if (mode === "auto" && !hasSender) {
      setSaveError(NEEDS_SENDER);
      return;
    }
    const isNew = saved.id === null;
    startSave(async () => {
      let id = saved.id;
      for (const step of ruleSaveSteps(contentChanged, saved.mode, mode)) {
        if (step === "conditions") {
          const result = await saveMailQuery({
            id,
            name: trimmed,
            conditions: toAiShape(query),
          });
          if (!result.ok) {
            setSaveError(result.error);
            return;
          }
          id = result.data.id;
          const storedId = id;
          setSaved((s) => ({ ...s, id: storedId, name: trimmed, gmailQuery }));
        } else if (id) {
          const result = await setMailQueryAutomation({
            id,
            autoImport: mode !== "off",
            autoConfirm: mode === "auto",
          });
          if (!result.ok) {
            setSaveError(
              contentChanged && id !== saved.id
                ? `The rule was saved but is still off. ${result.error}`
                : result.error,
            );
            return;
          }
          setSaved((s) => ({ ...s, mode }));
        }
      }
      toast.add({
        type: "success",
        title: "Rule saved",
        description:
          mode === "off"
            ? "It’s off, so it won’t import anything by itself."
            : mode === "review"
              ? "New matching emails will wait for your review."
              : "New matching emails will update your balances.",
      });
      if (isNew) router.push(RULES_HREF);
    });
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-4">
        <Link
          href={RULES_HREF}
          onClick={(event) => {
            // A modified click opens another tab and loses nothing here.
            if (!dirty || event.metaKey || event.ctrlKey || event.shiftKey) {
              return;
            }
            event.preventDefault();
            setLeaving(true);
          }}
          className={cn(
            buttonVariants({ variant: "ghost" }),
            "-ml-2 min-h-11 gap-1.5 px-2",
          )}
        >
          <ArrowLeft />
          All rules
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 text-xl font-semibold tracking-tight break-words">
            {saved.name || "New rule"}
          </h1>
          {dirty ? <StatusPill tone="amber">Not saved yet</StatusPill> : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={nameId}>Rule name</Label>
          <Input
            id={nameId}
            name="rule-name"
            autoComplete="off"
            maxLength={60}
            placeholder="HDFC debit alerts"
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="pointer-coarse:min-h-11"
          />
        </div>
      </div>

      <Step number={1} title="Which emails?">
        <MailAiPrompt ready={aiReady} current={query} onQuery={setQuery} />
        <MailQueryBuilder value={query} onChange={setQuery} />
        <Advanced gmailQuery={gmailQuery} mailboxes={mailboxes} />
      </Step>

      <Step number={2} title="Check the matches">
        <Matches gmailQuery={gmailQuery} mailboxes={mailboxes} />
      </Step>

      <Step number={3} title="What happens to new ones?">
        <RadioGroup
          aria-label="What happens to new emails"
          value={mode}
          disabled={saving}
          onValueChange={(value) => {
            const next = value as RuleMode;
            setSaveError(null);
            if (next === "auto" && mode !== "auto") {
              if (hasSender) setAskingAuto(true);
              else setSaveError(NEEDS_SENDER);
              return;
            }
            setMode(next);
          }}
          className="gap-2"
        >
          {MODES.map((option) => (
            // biome-ignore lint/a11y/noLabelWithoutControl: the RadioGroupItem renders the control.
            <label
              key={option.mode}
              className={cn(
                "flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors",
                mode === option.mode
                  ? "border-accent-foreground/30 bg-accent/50"
                  : "border-border hover:bg-muted/40",
              )}
            >
              <RadioGroupItem value={option.mode} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">
                  {MODE_LABEL[option.mode].label}
                </span>
                <span className="block text-xs text-muted-foreground text-pretty">
                  {option.detail}
                </span>
              </span>
            </label>
          ))}
        </RadioGroup>
        <p className="text-xs text-muted-foreground text-pretty">
          This applies to every connected Gmail account. Turning a rule on also
          picks up matching emails from the last two days.
        </p>
      </Step>

      <div role="alert">
        {saveError ? <InlineAlert tone="error">{saveError}</InlineAlert> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="lg"
          className="min-h-11 flex-1 sm:flex-none"
          loading={saving}
          disabled={saving || (saved.id !== null && !dirty)}
          onClick={save}
        >
          {saved.id !== null && !dirty ? "Saved" : "Save rule"}
        </Button>
        {rule ? (
          <ConfirmDialog
            trigger={
              <Button
                variant="ghost"
                className="min-h-11 gap-1.5 text-destructive sm:ml-auto"
              >
                <Trash2 />
                Delete rule
              </Button>
            }
            tone="destructive"
            title={`Delete “${saved.name}”?`}
            description="Only the rule goes. Your emails and the transactions already imported stay."
            confirmLabel="Delete"
            successMessage="Rule deleted"
            action={async () => {
              const result = await deleteMailQuery(rule.id);
              if (result.ok) router.replace(RULES_HREF);
              return result;
            }}
          />
        ) : null}
      </div>

      <Ask
        open={askingAuto}
        onOpenChange={setAskingAuto}
        title="Add without review?"
        body="Every matching email will change your balances with nobody checking it first. Choose this only if the rule matches nothing but real transactions. It starts when you save."
        cancel="Keep review"
        action="Add automatically"
        onConfirm={() => setMode("auto")}
      />
      <Ask
        open={leaving}
        onOpenChange={setLeaving}
        title="Leave without saving?"
        body="Your changes to this rule will be lost."
        cancel="Stay here"
        action="Leave"
        onConfirm={() => router.push(RULES_HREF)}
      />
    </div>
  );
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  const id = `rule-step-${number}`;
  return (
    <section aria-labelledby={id} className="surface rounded-2xl p-4 sm:p-5">
      <h2 id={id} className="mb-4 text-base font-semibold tracking-tight">
        {number}. {title}
      </h2>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Ask({
  open,
  onOpenChange,
  title,
  body,
  cancel,
  action,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  cancel: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The Gmail search the conditions become, for people who know its syntax. */
function Advanced({
  gmailQuery,
  mailboxes,
}: {
  gmailQuery: string;
  mailboxes: MailboxOption[];
}) {
  const account = mailboxes.find((m) => m.status === "active");
  return (
    <Collapsible>
      <CollapsibleTrigger className="group/adv inline-flex min-h-9 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none pointer-coarse:min-h-11">
        Advanced
        <ChevronDown className="size-3.5 transition-transform group-data-[panel-open]/adv:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 space-y-2 rounded-xl bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">
            These conditions as a Gmail search:
          </p>
          <code className="block font-mono text-xs/relaxed whitespace-pre-wrap break-all">
            {gmailQuery || "(no conditions yet)"}
          </code>
          {gmailQuery ? (
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton value={gmailQuery} label="Copy" />
              {account ? (
                <a
                  href={`https://mail.google.com/mail/u/${encodeURIComponent(account.email)}/#search/${encodeURIComponent(gmailQuery)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(
                    buttonVariants({ variant: "ghost", size: "sm" }),
                    "gap-1.5 pointer-coarse:min-h-11",
                  )}
                >
                  Open in Gmail
                  <ExternalLink />
                </a>
              ) : null}
            </div>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Shows what the conditions find, and imports old emails when asked to. */
function Matches({
  gmailQuery,
  mailboxes,
}: {
  gmailQuery: string;
  mailboxes: MailboxOption[];
}) {
  const active = mailboxes.filter((m) => m.status === "active");
  const [chosenId, setChosenId] = useState<string | null>(null);
  const mailbox = active.find((m) => m.id === chosenId) ?? active[0] ?? null;
  const selectId = useId();
  const [messages, setMessages] = useState<MailSearchMessage[] | null>(null);
  const [estimate, setEstimate] = useState(0);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [ranQuery, setRanQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [loadingMore, setLoadingMore] = useState(false);
  const [importing, startImport] = useTransition();
  const [importResult, setImportResult] = useState<MailImportResult | null>(
    null,
  );
  const [asking, setAsking] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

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

  const current = messages !== null && ranQuery === gmailQuery;
  const more = nextPageToken !== null;
  const count = messages
    ? more
      ? Math.max(estimate, messages.length)
      : messages.length
    : 0;

  function run(q: string, pageToken: string | null) {
    if (!mailbox || !q) return;
    setError(null);
    setLoadingMore(pageToken !== null);
    startSearch(async () => {
      const result = await searchMail({
        mailboxId: mailbox.id,
        query: q,
        pageToken,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setRanQuery(q);
      setEstimate(result.data.resultSizeEstimate);
      setNextPageToken(result.data.nextPageToken);
      setMessages((previous) =>
        pageToken && previous
          ? [...previous, ...result.data.messages]
          : result.data.messages,
      );
    });
  }

  function runImport() {
    if (!mailbox || !ranQuery) return;
    setError(null);
    startImport(async () => {
      const result = await importMailTransactions({
        mailboxId: mailbox.id,
        query: ranQuery,
      });
      if (!result.ok) {
        setError(result.error);
        setImportResult(null);
        return;
      }
      setImportResult(result.data);
      // The listed emails' badges are stale now.
      run(ranQuery, null);
    });
  }

  const mergeStates = (states: Record<string, MailImportState>) =>
    setMessages(
      (previous) =>
        previous?.map((m) =>
          m.id in states ? { ...m, importState: states[m.id] } : m,
        ) ?? null,
    );

  return (
    <>
      <p className="text-sm text-muted-foreground text-pretty">
        Make sure the rule finds only the emails you want. Looking imports
        nothing.
      </p>

      {active.length > 1 ? (
        <div className="space-y-1.5">
          <Label htmlFor={selectId}>Look in</Label>
          <NativeSelect
            id={selectId}
            className="w-full sm:w-80"
            value={mailbox.id}
            disabled={searching || importing}
            onChange={(event) => {
              setChosenId(event.target.value);
              setMessages(null);
              setNextPageToken(null);
              setError(null);
              setImportResult(null);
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
          loading={searching && !loadingMore}
          disabled={!gmailQuery || searching || importing}
          onClick={() => run(gmailQuery, null)}
        >
          <Search className="size-4" />
          {messages ? "Check again" : "Show matching emails"}
        </Button>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {!gmailQuery
            ? "Fill in a condition in step 1 first."
            : messages && !current
              ? "You changed the conditions. Check again."
              : ""}
        </p>
      </div>

      <div role="alert">
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      </div>
      <div role="status">
        {importResult ? (
          <ImportSummary
            result={importResult}
            importing={importing || searching}
            canContinue={current}
            onMore={runImport}
          />
        ) : null}
      </div>

      {messages && current ? (
        <MailResults
          key={`${mailbox.id}:${ranQuery}`}
          mailboxId={mailbox.id}
          onStates={mergeStates}
          messages={messages}
          estimate={estimate}
          hasMore={more}
          loadingMore={searching && loadingMore}
          onLoadMore={() => run(ranQuery, nextPageToken)}
          onOpen={setOpenId}
          importAll={{
            count,
            estimate: more,
            importing,
            disabled: importing || searching || count === 0,
            onRun: () => (count > 10 || more ? setAsking(true) : runImport()),
          }}
        />
      ) : searching && !loadingMore ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : null}

      <Ask
        open={asking}
        onOpenChange={setAsking}
        title={`Import ${more ? "about " : ""}${count} emails?`}
        body="Each one becomes a transaction that waits for your review. Balances change only after you confirm them."
        cancel="Cancel"
        action="Import"
        onConfirm={runImport}
      />
      <MailMessageSheet
        mailboxId={mailbox.id}
        messageId={openId}
        listed={messages?.find((m) => m.id === openId) ?? null}
        onStates={mergeStates}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

function ImportSummary({
  result,
  importing,
  canContinue,
  onMore,
}: {
  result: MailImportResult;
  importing: boolean;
  /** The conditions on screen are still the ones that were imported. */
  canContinue: boolean;
  onMore: () => void;
}) {
  const nothing =
    result.imported + result.skipped + result.failed === 0 && !result.error;
  return (
    <InlineAlert
      tone={result.error ? "warning" : nothing ? "info" : "success"}
      title={
        nothing
          ? result.alreadyRead
            ? `Nothing new. All ${result.alreadyRead} matches were read before.`
            : "No emails match."
          : describeImport(result)
      }
    >
      {result.error ? <p>{result.error}</p> : null}
      {result.failed > 0 ? (
        <p>
          The reason is on each failed email below. Once it’s fixed, tick them
          and choose Import selected.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {result.imported > 0 ? (
          <Link
            href={REVIEW_HREF}
            className={cn(
              buttonVariants({ variant: "outline", size: "sm" }),
              "pointer-coarse:min-h-11",
            )}
          >
            Review transactions
          </Link>
        ) : null}
        {result.more && canContinue ? (
          <Button
            variant="outline"
            size="sm"
            className="pointer-coarse:min-h-11"
            loading={importing}
            onClick={onMore}
          >
            Import the next batch
          </Button>
        ) : null}
      </div>
    </InlineAlert>
  );
}
