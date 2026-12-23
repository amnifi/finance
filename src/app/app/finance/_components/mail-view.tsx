"use client";

import {
  ArrowDownToLine,
  ArrowLeft,
  BookmarkPlus,
  ChevronDown,
  ExternalLink,
  ImageOff,
  Inbox,
  ListFilter,
  Paperclip,
  Pencil,
  RotateCcw,
  Save,
  Search,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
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
import { CopyButton } from "@/components/ui/copy-button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import type { MailImportResult } from "@/lib/finance/mail-importer";
import type { MailImportState } from "@/lib/finance/mail-queries";
import {
  buildGmailQuery,
  type MailGroup,
  newRule,
  parseMailGroup,
  toAiShape,
} from "@/lib/finance/mail-query";
import { financeDayKey, formatDayWithYear } from "@/lib/finance/model";
import type { GmailMessageDetail } from "@/lib/google/gmail";
import { cn } from "@/lib/utils";
import {
  importMailTransactions,
  type MailActivityRun,
  type MailSearchMessage,
  processSelectedMail,
  readMail,
  saveMailQuery,
  searchMail,
} from "../mail/actions";
import { MailAiPrompt } from "./mail-ai-prompt";
import { MailAvatar } from "./mail-avatar";
import {
  AddMailboxButton,
  type MailAutomationSummary,
  type MailboxOption,
} from "./mail-hero";
import { MailOverview } from "./mail-overview";
import { MailQueryBuilder } from "./mail-query-builder";
import {
  describeImport,
  displayName,
  MailResults,
  REVIEW_HREF,
  STATE_PILL,
  selectable,
  timeFormat,
} from "./mail-results";
import { MailRuleSheet } from "./mail-rule-sheet";
import { type SavedQueryOption, SaveQueryDialog } from "./mail-saved-queries";

type View = "overview" | "search";

type Confirm =
  | { kind: "new" }
  | { kind: "pick"; saved: SavedQueryOption; search: boolean }
  | { kind: "import" }
  | null;

function initialQuery(): MailGroup {
  return {
    type: "group",
    id: "root",
    combinator: "and",
    children: [newRule()],
  };
}

/** The address of a view, so the phone's back gesture steps between them. */
function viewUrl(view: View, ruleId: string | null): string {
  if (view === "overview") return window.location.pathname;
  const params = new URLSearchParams({ view: "search" });
  if (ruleId) params.set("rule", ruleId);
  return `${window.location.pathname}?${params}`;
}

export function MailView({
  mailboxes,
  savedQueries,
  initialMailboxId,
  aiReady,
  summary,
  reviewCount,
  runs,
}: {
  mailboxes: MailboxOption[];
  savedQueries: SavedQueryOption[];
  initialMailboxId: string | null;
  aiReady: boolean;
  summary: MailAutomationSummary | null;
  reviewCount: number;
  runs: MailActivityRun[] | null;
}) {
  const [view, setView] = useState<View>("overview");
  const [sheetRuleId, setSheetRuleId] = useState<string | null>(null);
  const [mailboxId, setMailboxId] = useState<string | null>(
    () =>
      mailboxes.find((m) => m.id === initialMailboxId)?.id ??
      mailboxes.find((m) => m.status === "active")?.id ??
      mailboxes[0]?.id ??
      null,
  );
  const [query, setQuery] = useState<MailGroup>(initialQuery);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{
    mode: "create" | "rename";
    key: number;
  } | null>(null);
  const [messages, setMessages] = useState<MailSearchMessage[] | null>(null);
  const [estimate, setEstimate] = useState(0);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [ranQuery, setRanQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [searching, startSearch] = useTransition();
  const [loadingMore, setLoadingMore] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [saving, startSave] = useTransition();
  const [importing, startImport] = useTransition();
  const [importResult, setImportResult] = useState<{
    result: MailImportResult;
    query: string;
  } | null>(null);

  const [queryOpen, setQueryOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const mailboxSelectId = useId();
  const queryPanelId = useId();

  const gmailQuery = useMemo(() => buildGmailQuery(query), [query]);
  const blankQuery = useMemo(() => buildGmailQuery(initialQuery()), []);
  const mailbox = mailboxes.find((m) => m.id === mailboxId) ?? null;
  const active = savedQueries.find((q) => q.id === activeId) ?? null;
  const dirty = active ? active.gmailQuery !== gmailQuery : false;
  const canSearch = Boolean(mailbox && mailbox.status === "active");
  /** Edits that starting over or loading another rule would throw away. */
  const edited = active ? dirty : gmailQuery !== blankQuery;
  /** The listed results answer the query on screen, so a count can be quoted. */
  const resultsCurrent = messages !== null && ranQuery === gmailQuery;
  const matchCount = messages
    ? nextPageToken
      ? Math.max(estimate, messages.length)
      : messages.length
    : 0;
  const matchCountIsEstimate = nextPageToken !== null;
  const sheetRule = savedQueries.find((q) => q.id === sheetRuleId) ?? null;

  /** Puts a rule's conditions in the builder; the results shown are dropped. */
  function loadRule(saved: SavedQueryOption): MailGroup | null {
    const group = parseMailGroup(saved.conditions);
    if (!group) return null;
    setQuery({ ...group, id: "root" });
    setActiveId(saved.id);
    setImportResult(null);
    setMessages(null);
    setNextPageToken(null);
    setError(null);
    return group;
  }

  // Mirrors the address into the view: read on load and on back/forward.
  const applyLocation = useRef<() => void>(() => {});
  useEffect(() => {
    applyLocation.current = () => {
      const params = new URLSearchParams(window.location.search);
      if (params.get("view") !== "search") {
        setView("overview");
        return;
      }
      setView("search");
      const id = params.get("rule");
      if (id && id !== activeId) {
        const saved = savedQueries.find((q) => q.id === id);
        if (saved) loadRule(saved);
      }
    };
  });
  useEffect(() => {
    applyLocation.current();
    const onPop = () => applyLocation.current();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  if (mailboxes.length === 0) {
    return (
      <EmptyState
        icon={Inbox}
        title="Connect your first Gmail mailbox"
        description="Finance asks Google for read-only access to its mail. Only this Finance account can search it, and removing it revokes the access at Google."
        action={<AddMailboxButton label="Connect Gmail" />}
      />
    );
  }

  /** Opens the search workspace, as a history entry the back gesture undoes. */
  function openSearch(ruleId: string | null) {
    if (view !== "search") {
      window.history.pushState(
        { mailView: "search" },
        "",
        viewUrl("search", ruleId),
      );
      setView("search");
    } else {
      window.history.replaceState(
        window.history.state,
        "",
        viewUrl("search", ruleId),
      );
    }
    window.scrollTo({ top: 0 });
  }

  function backToOverview() {
    if (window.history.state?.mailView === "search") {
      window.history.back();
      return;
    }
    window.history.replaceState(null, "", viewUrl("overview", null));
    setView("overview");
  }

  function run(q: string, pageToken: string | null) {
    if (mailbox?.status !== "active") return;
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

  function selectMailbox(id: string) {
    setMailboxId(id);
    setMessages(null);
    setNextPageToken(null);
    setError(null);
    setImportResult(null);
  }

  /** A blank workspace, from "Search mail" or "New rule". */
  function requestBlank() {
    if (view === "overview" && edited && !active) {
      // Unsaved work from a visit a moment ago: pick up where it was left.
      openSearch(null);
      return;
    }
    if (edited) setConfirm({ kind: "new" });
    else {
      startNew();
      openSearch(null);
    }
  }

  /** Opens a rule in the workspace, asking first when edits would be lost. */
  function requestRule(saved: SavedQueryOption, search: boolean) {
    if (saved.id !== activeId && edited) {
      setConfirm({ kind: "pick", saved, search });
      return;
    }
    openRule(saved, search);
  }

  function openRule(saved: SavedQueryOption, search: boolean) {
    setSheetRuleId(null);
    // The same rule with edits in progress keeps them.
    const group =
      saved.id === activeId && dirty
        ? query
        : (loadRule(saved) ?? parseMailGroup(saved.conditions));
    if (!group) return;
    openSearch(saved.id);
    if (search) run(buildGmailQuery(group), null);
  }

  /** Reads the matches into transactions waiting for review. */
  function runImport(q: string) {
    if (mailbox?.status !== "active" || !q) return;
    setError(null);
    startImport(async () => {
      const result = await importMailTransactions({
        mailboxId: mailbox.id,
        query: q,
      });
      if (!result.ok) {
        setError(result.error);
        setImportResult(null);
        return;
      }
      setImportResult({ result: result.data, query: q });
      // The listed results' badges are stale now: search again to refresh.
      if (messages && ranQuery) run(ranQuery, null);
    });
  }

  function startNew() {
    setQuery(initialQuery());
    setActiveId(null);
    setMessages(null);
    setNextPageToken(null);
    setError(null);
    setImportResult(null);
  }

  function saveChanges() {
    if (!active) return;
    startSave(async () => {
      const result = await saveMailQuery({
        id: active.id,
        name: active.name,
        conditions: toAiShape(query),
      });
      if (result.ok) toast.add({ type: "success", title: "Rule saved" });
      else toast.add({ type: "error", title: result.error });
    });
  }

  const gmailSearchUrl = mailbox
    ? `https://mail.google.com/mail/u/${encodeURIComponent(mailbox.email)}/#search/${encodeURIComponent(gmailQuery)}`
    : null;
  const listed = openId
    ? (messages?.find((m) => m.id === openId) ?? null)
    : null;
  const mergeStates = (states: Record<string, MailImportState>) =>
    setMessages(
      (previous) =>
        previous?.map((m) =>
          m.id in states ? { ...m, importState: states[m.id] } : m,
        ) ?? null,
    );

  return (
    <div className="space-y-6">
      {view === "overview" ? (
        <MailOverview
          mailboxes={mailboxes}
          savedQueries={savedQueries}
          summary={summary}
          runs={runs}
          reviewCount={reviewCount}
          onSearch={requestBlank}
          onNewRule={requestBlank}
          onOpenRule={setSheetRuleId}
        />
      ) : (
        <>
          {mailbox && mailbox.status !== "active" ? (
            <InlineAlert
              tone="warning"
              title={`Reconnect ${mailbox.email} to search it`}
            >
              <p>
                {mailbox.lastError ??
                  "The access was revoked or expired. Reconnect the account to search it again."}
              </p>
              <div className="mt-2">
                <AddMailboxButton label="Reconnect" variant="outline" />
              </div>
            </InlineAlert>
          ) : null}

          <section aria-label="Search builder" className="surface rounded-2xl">
            <div className="space-y-3 p-4 sm:p-5">
              <Button
                variant="ghost"
                className="-ml-2 min-h-11 gap-1.5 px-2"
                onClick={backToOverview}
              >
                <ArrowLeft />
                Mail
              </Button>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-semibold tracking-tight">
                    {active ? active.name : "New rule"}
                  </h2>
                  {edited ? (
                    <StatusPill tone="amber" dot>
                      Unsaved
                    </StatusPill>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {active ? (
                    <>
                      <Button
                        size="sm"
                        className="gap-1.5"
                        loading={saving}
                        disabled={!dirty || !gmailQuery}
                        onClick={saveChanges}
                      >
                        <Save />
                        Save
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1.5"
                        disabled={!gmailQuery}
                        onClick={() =>
                          setDialog({ mode: "rename", key: Date.now() })
                        }
                      >
                        <Pencil />
                        Rename
                      </Button>
                    </>
                  ) : null}
                  <Button
                    variant={active ? "outline" : "default"}
                    size="sm"
                    className="gap-1.5"
                    disabled={!gmailQuery}
                    onClick={() =>
                      setDialog({ mode: "create", key: Date.now() })
                    }
                  >
                    <BookmarkPlus />
                    {active ? "Save as new rule" : "Save as rule"}
                  </Button>
                </div>
              </div>
            </div>

            <div className="space-y-5 border-t border-border p-4 sm:p-5">
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
                <Label
                  htmlFor={mailboxSelectId}
                  className="shrink-0 text-xs font-medium text-muted-foreground"
                >
                  Searching mailbox
                </Label>
                {mailboxes.length > 1 ? (
                  <NativeSelect
                    id={mailboxSelectId}
                    className="w-full sm:w-80"
                    value={mailboxId ?? ""}
                    onChange={(event) => selectMailbox(event.target.value)}
                  >
                    {mailboxes.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.email}
                        {m.status === "active" ? "" : " (needs reconnect)"}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <p
                    id={mailboxSelectId}
                    className="min-w-0 truncate text-sm font-medium"
                  >
                    {mailbox?.email}
                  </p>
                )}
              </div>

              <MailAiPrompt
                ready={aiReady}
                current={query}
                onQuery={setQuery}
              />

              <div className="space-y-3">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                  <ListFilter className="size-3.5" />
                  Conditions
                </p>
                <MailQueryBuilder
                  value={query}
                  onChange={setQuery}
                  onSubmit={() => {
                    if (canSearch && !searching) run(gmailQuery, null);
                  }}
                />
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-ml-2 gap-1.5"
                    aria-expanded={queryOpen}
                    aria-controls={queryPanelId}
                    onClick={() => setQueryOpen((v) => !v)}
                  >
                    {queryOpen ? "Hide Gmail query" : "Show Gmail query"}
                    <ChevronDown
                      className={cn(
                        "transition-transform",
                        queryOpen && "rotate-180",
                      )}
                    />
                  </Button>
                  <div className="flex items-center gap-1 sm:ml-auto">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="gap-1.5"
                      onClick={() =>
                        edited ? setConfirm({ kind: "new" }) : startNew()
                      }
                    >
                      <RotateCcw />
                      Start over
                    </Button>
                    {gmailSearchUrl ? (
                      <a
                        href={gmailSearchUrl}
                        target="_blank"
                        rel="noreferrer"
                        className={cn(
                          buttonVariants({ variant: "ghost", size: "sm" }),
                          "gap-1.5",
                        )}
                      >
                        Open in Gmail
                        <ExternalLink />
                      </a>
                    ) : null}
                  </div>
                </div>
                {queryOpen ? (
                  <div
                    id={queryPanelId}
                    className="overflow-hidden rounded-2xl border border-border bg-muted/40"
                  >
                    <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
                      <span className="text-xs font-medium text-muted-foreground">
                        Gmail query
                      </span>
                      {gmailQuery ? (
                        <CopyButton
                          value={gmailQuery}
                          label="Copy query"
                          className="ml-auto"
                        />
                      ) : null}
                    </div>
                    <code className="block overflow-x-auto px-3 py-3 font-mono text-xs/relaxed whitespace-pre-wrap break-all">
                      {gmailQuery || (
                        <span className="text-muted-foreground">
                          Empty. This would match all mail.
                        </span>
                      )}
                    </code>
                  </div>
                ) : null}
              </div>
            </div>

            <div className="sticky bottom-[calc(4.4rem+env(safe-area-inset-bottom))] z-10 flex gap-2 rounded-b-3xl border-t border-border bg-card p-3 md:static md:bg-muted/40 md:px-5">
              <Button
                size="lg"
                className="flex-1 gap-1.5 md:flex-none"
                loading={searching && !loadingMore}
                disabled={!canSearch || searching}
                onClick={() => run(gmailQuery, null)}
              >
                <Search className="size-4" />
                Search mail
              </Button>
            </div>
          </section>

          <div className="sr-only" aria-live="polite" role="status">
            {searching && !loadingMore
              ? "Searching mail"
              : messages && !error
                ? "Search finished"
                : ""}
          </div>

          <div role="alert">
            {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
          </div>

          <div aria-live="polite" role="status">
            {importResult ? (
              <ImportSummary
                result={importResult.result}
                importing={importing}
                onMore={() => runImport(importResult.query)}
              />
            ) : null}
          </div>

          {messages && !resultsCurrent ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              <p className="min-w-0 flex-1">
                Conditions changed — search again to update these results.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="bg-card"
                loading={searching && !loadingMore}
                disabled={!canSearch || searching || !gmailQuery}
                onClick={() => run(gmailQuery, null)}
              >
                Search again
              </Button>
            </div>
          ) : null}

          {messages ? (
            <MailResults
              key={`${mailbox?.id}:${ranQuery}`}
              mailboxId={mailbox?.id ?? ""}
              onStates={mergeStates}
              title={active && !dirty ? active.name : null}
              messages={messages}
              estimate={estimate}
              hasMore={nextPageToken !== null}
              loadingMore={searching && loadingMore}
              onLoadMore={() => run(ranQuery, nextPageToken)}
              onOpen={setOpenId}
              importAll={
                resultsCurrent && gmailQuery
                  ? {
                      count: matchCount,
                      estimate: matchCountIsEstimate,
                      importing,
                      disabled: !canSearch || importing || matchCount === 0,
                      onRun: () =>
                        matchCount > 10 || matchCountIsEstimate
                          ? setConfirm({ kind: "import" })
                          : runImport(gmailQuery),
                    }
                  : null
              }
            />
          ) : searching ? (
            <ResultsSkeleton />
          ) : (
            <p className="px-1 text-xs text-muted-foreground text-pretty">
              Search to see the emails these conditions find. Nothing is
              imported until you choose to.
            </p>
          )}
        </>
      )}

      <MailRuleSheet
        rule={sheetRule}
        runs={runs}
        onOpenChange={(open) => {
          if (!open) setSheetRuleId(null);
        }}
        onEdit={(saved) => requestRule(saved, false)}
        onFind={(saved) => requestRule(saved, true)}
      />

      {dialog ? (
        <SaveQueryDialog
          key={dialog.key}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          mode={dialog.mode}
          initialName={dialog.mode === "rename" ? (active?.name ?? "") : ""}
          savedId={activeId}
          conditions={toAiShape(query)}
          onSaved={(id) => {
            // Stay in the workspace, now editing the saved rule.
            setActiveId(id);
            window.history.replaceState(
              window.history.state,
              "",
              viewUrl("search", id),
            );
          }}
        />
      ) : null}

      <ConfirmPrompt
        state={confirm}
        matchCount={matchCount}
        estimate={matchCountIsEstimate}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const current = confirm;
          setConfirm(null);
          if (current?.kind === "new") {
            startNew();
            openSearch(null);
          } else if (current?.kind === "pick") {
            openRule(current.saved, current.search);
          } else if (current?.kind === "import") runImport(gmailQuery);
        }}
      />

      <MessageSheet
        mailboxId={mailbox?.id ?? null}
        messageId={openId}
        listed={listed}
        onStates={mergeStates}
        onClose={() => setOpenId(null)}
      />
    </div>
  );
}

/** One alert dialog for discarding edits and for a large import. */
function ConfirmPrompt({
  state,
  matchCount,
  estimate,
  onCancel,
  onConfirm,
}: {
  state: Confirm;
  matchCount: number;
  estimate: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  // Keep the last copy while the dialog animates closed.
  const [last, setLast] = useState(state);
  if (state && state !== last) setLast(state);
  const shown = state ?? last;
  const copy =
    shown?.kind === "import"
      ? {
          title: `Import ${estimate ? "about " : ""}${matchCount} ${matchCount === 1 ? "email" : "emails"}?`,
          body: "Each email is read into a transaction that waits in review. Nothing touches an account balance until you confirm it.",
          action: "Import",
        }
      : shown?.kind === "pick"
        ? {
            title: "Discard your unsaved changes?",
            body: `Opening “${shown.saved.name}” replaces the conditions you have built.`,
            action: "Discard and open",
          }
        : {
            title: "Discard your unsaved changes?",
            body: "Starting a new rule clears the conditions you have built.",
            action: "Discard",
          };
  return (
    <AlertDialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{copy.title}</AlertDialogTitle>
          <AlertDialogDescription>{copy.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            {copy.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ResultsSkeleton() {
  return (
    <ul
      aria-label="Searching"
      className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card"
    >
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="flex gap-3 p-4">
          <Skeleton className="size-10 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3.5 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function ImportSummary({
  result,
  importing,
  onMore,
}: {
  result: MailImportResult;
  importing: boolean;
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
            ? `Nothing new — all ${result.alreadyRead} matches were read before.`
            : "No emails match this query."
          : describeImport(result)
      }
    >
      {result.error ? <p>{result.error}</p> : null}
      {result.imported > 0 ? (
        <p>
          New transactions wait in review and do not touch any balance until you
          confirm them.
        </p>
      ) : null}
      {result.failed > 0 ? (
        <p>
          The reason is on each failed email in the results. They are not read
          again on their own — tick them and Import selected once you have fixed
          the cause.
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {result.imported > 0 ? (
          <a
            href={REVIEW_HREF}
            className={cn(buttonVariants({ size: "sm" }), "gap-1.5")}
          >
            Review transactions
          </a>
        ) : null}
        {result.more ? (
          <Button
            variant="outline"
            size="sm"
            loading={importing}
            onClick={onMore}
          >
            Import next batch
          </Button>
        ) : null}
      </div>
    </InlineAlert>
  );
}

/**
 * The message HTML runs in a sandboxed frame with no scripts, and a CSP that
 * blocks remote images until asked: a tracking pixel would otherwise tell the
 * sender the mail was read from here.
 */
function emailDocument(html: string, remoteImages: boolean): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: cid:${remoteImages ? " https: http:" : ""}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{margin:12px;font-family:system-ui,sans-serif;font-size:14px;color:#111;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
}

function MessageSheet({
  mailboxId,
  messageId,
  listed,
  onStates,
  onClose,
}: {
  mailboxId: string | null;
  messageId: string | null;
  /** The search result the message came from, for its import state. */
  listed: MailSearchMessage | null;
  onStates: (states: Record<string, MailImportState>) => void;
  onClose: () => void;
}) {
  const mobile = useIsMobile();
  return (
    <Sheet
      open={messageId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side={mobile ? "bottom" : "right"}
        className="gap-0 p-0 shadow-lift data-[side=bottom]:rounded-t-2xl data-[side=bottom]:h-[90dvh] data-[side=bottom]:max-h-[90dvh] data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        {mailboxId && messageId ? (
          <MessageBody
            key={messageId}
            mailboxId={mailboxId}
            messageId={messageId}
            listed={listed}
            onStates={onStates}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function MessageBody({
  mailboxId,
  messageId,
  listed,
  onStates,
}: {
  mailboxId: string;
  messageId: string;
  listed: MailSearchMessage | null;
  onStates: (states: Record<string, MailImportState>) => void;
}) {
  const [importing, startImport] = useTransition();
  const [importError, setImportError] = useState<string | null>(null);
  const state = listed?.importState;
  const canImport = listed ? selectable(listed) : false;
  const reason = state?.elsewhere
    ? "Already imported through another mailbox"
    : "Already has a transaction";

  function importThis() {
    if (!listed) return;
    setImportError(null);
    startImport(async () => {
      const response = await processSelectedMail({
        mailboxId,
        messages: [{ id: listed.id, messageIdHeader: listed.messageIdHeader }],
      });
      if (!response.ok) {
        setImportError(response.error);
        return;
      }
      onStates(response.data.states);
      if (response.data.result.error) {
        setImportError(
          `${describeImport(response.data.result)}. ${response.data.result.error}`,
        );
        return;
      }
      toast.add({
        type: "success",
        title: describeImport(response.data.result),
        description:
          response.data.result.imported > 0
            ? "The transaction waits in review until you confirm it."
            : undefined,
      });
    });
  }

  const [message, setMessage] = useState<GmailMessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteImages, setRemoteImages] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readMail({ mailboxId, messageId }).then((result) => {
      if (cancelled) return;
      if (result.ok) setMessage(result.data);
      else setError(result.error);
    });
    return () => {
      cancelled = true;
    };
  }, [mailboxId, messageId]);

  return (
    <>
      <SheetHeader className="gap-3 border-b border-border/70 p-4 pr-12 sm:p-5 sm:pr-12">
        <SheetTitle className="text-lg font-semibold tracking-tight break-words text-balance">
          {message ? message.subject || "(no subject)" : "Loading message…"}
        </SheetTitle>
        <SheetDescription
          render={<div />}
          className="flex min-w-0 items-start gap-3"
        >
          {message ? (
            <>
              <MailAvatar label={displayName(message.from)} />
              <div className="min-w-0 flex-1 space-y-0.5 text-xs">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {displayName(message.from)}
                  </span>
                  <span className="text-muted-foreground">
                    {formatDayWithYear(financeDayKey(new Date(message.date)))},{" "}
                    {timeFormat.format(new Date(message.date))}
                  </span>
                </p>
                <p className="break-all text-muted-foreground">
                  {message.from}
                </p>
                <p className="break-words text-muted-foreground">
                  To {message.to}
                  {message.cc ? ` · Cc ${message.cc}` : ""}
                </p>
              </div>
            </>
          ) : (
            <>
              <Skeleton className="size-10 rounded-full" />
              <div className="flex-1 space-y-2 pt-1">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </>
          )}
        </SheetDescription>
      </SheetHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4 sm:p-5">
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        {!message && !error ? (
          <div className="space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-48 w-full rounded-xl" />
          </div>
        ) : null}

        {message?.attachments.length ? (
          <ul className="flex shrink-0 flex-wrap gap-2">
            {message.attachments.map((attachment, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: filenames repeat within one message often enough.
                key={`${attachment.filename}-${index}`}
                className="inline-flex max-w-full items-center gap-2 rounded-xl border border-border bg-muted/40 px-2.5 py-1.5 text-xs"
              >
                <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-medium">
                  {attachment.filename}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {Math.max(1, Math.round(attachment.size / 1024))}&nbsp;KB
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        {message?.html ? (
          <>
            {!remoteImages ? (
              <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <ImageOff className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  Remote images are blocked so senders can&apos;t tell you
                  opened this.
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-card"
                  onClick={() => setRemoteImages(true)}
                >
                  Load images
                </Button>
              </div>
            ) : null}
            <iframe
              title="Message body"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              srcDoc={emailDocument(message.html, remoteImages)}
              className="min-h-64 w-full flex-1 rounded-xl border border-border bg-white"
            />
          </>
        ) : message?.text ? (
          <pre className="overflow-x-auto font-sans text-sm whitespace-pre-wrap break-words">
            {message.text}
          </pre>
        ) : message ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <TriangleAlert className="size-4" />
            {message.snippet || "This message has no readable body."}
          </p>
        ) : null}
      </div>

      {listed ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/70 p-3 sm:px-5">
          {state ? (
            <StatusPill tone={STATE_PILL[state.status].tone} dot>
              {state.elsewhere
                ? `${STATE_PILL[state.status].label} · other mailbox`
                : STATE_PILL[state.status].label}
            </StatusPill>
          ) : (
            <StatusPill tone="slate">Not imported</StatusPill>
          )}
          {importError ? (
            <p role="alert" className="min-w-0 flex-1 text-xs text-destructive">
              {importError}
            </p>
          ) : !canImport ? (
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              {reason}
            </p>
          ) : (
            <span className="flex-1" />
          )}
          {state?.transactionId ? (
            <Link
              href={REVIEW_HREF}
              className={cn(buttonVariants({ variant: "outline" }), "gap-1.5")}
            >
              Review transaction
            </Link>
          ) : null}
          <Button
            className="ml-auto gap-1.5 pointer-coarse:min-h-11"
            loading={importing}
            disabled={!canImport || importing}
            onClick={importThis}
          >
            {importing ? null : <ArrowDownToLine className="size-4" />}
            {importing ? "Importing…" : "Import this email"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
