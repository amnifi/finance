"use client";

import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  History,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { BreadcrumbLeaf } from "@/components/app-shell/breadcrumbs";
import { IconTile } from "@/components/brand/primitives";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { AgentMessage, AgentToolResult } from "@/lib/ai/agent";
import type { ChatSummary } from "@/lib/finance/assistant-chats";
import type { AssistantModelChoice } from "@/lib/finance/assistant-models";
import {
  type AssistantPendingCall,
  DECLINED_RESULT,
  READ_TOOL_NAMES,
  SKIPPED_RESULT,
} from "@/lib/finance/assistant-pending";
import {
  type DashboardChange,
  panel,
  panelLabels,
  parseDashboard,
} from "@/lib/finance/dashboard";
import { FINANCE_TIME_ZONE } from "@/lib/finance/model";
import { WEB_SEARCH_TOOL } from "@/lib/settings/web-search";
import { cn } from "@/lib/utils";
import {
  type AssistantReply,
  type AssistantState,
  deleteAssistantChat,
  listAssistantChats,
  previewDashboardChange,
  resolveAssistantCalls,
  sendAssistantMessage,
} from "../assistant-actions";
import { assistantBlockRenderer } from "./assistant-blocks";
import { AssistantComposer } from "./assistant-composer";
import { AssistantModelPicker } from "./assistant-model-picker";

const FinanceDashboard = dynamic(() => import("./finance-dashboard"), {
  ssr: false,
});
const BASE = "/app/finance/assistant";
/** The viewer's last say on web search, kept between chats. */
const WEB_SEARCH_PREF = "finance-assistant:web-search";

/**
 * Shown in turn while a reply is on its way. The app doesn't know which
 * tools the model will reach for, so these stay general.
 */
const WORKING = [
  "Reading your accounts…",
  "Looking through transactions…",
  "Adding up the figures…",
  "Putting the answer together…",
];

const SUGGESTIONS = [
  "How much did I spend on food last month?",
  "Add ₹450 lunch at Swiggy today from my HDFC card",
  "File my uncategorised transactions",
  "What do my credit cards owe right now?",
];

/** "search_transactions" → "Search transactions". */
function toolLabel(name: string): string {
  const words = name.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const WHEN = new Intl.DateTimeFormat("en-IN", {
  timeZone: FINANCE_TIME_ZONE,
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * The assistant page: past chats beside the open one. Each chat is stored
 * on the server, so it can be picked up later from any device; opening the
 * page fresh starts a new one.
 */
export function AssistantWorkspace({
  ready,
  webSearch = false,
  chatId,
  initial,
  initialModel,
  chats: initialChats,
  ask = null,
}: {
  ready: boolean;
  /** Whether a site admin has set up web search. */
  webSearch?: boolean;
  chatId: string | null;
  initial: AssistantState;
  /** The model the chat was last run on; null for the default. */
  initialModel: AssistantModelChoice | null;
  chats: ChatSummary[];
  /** A first message to put in the box, ready to edit and send. */
  ask?: string | null;
}) {
  const [chats, setChats] = useState(initialChats);
  const [current, setCurrent] = useState(chatId);

  async function refreshChats() {
    const result = await listAssistantChats();
    if (result.ok) setChats(result.data);
  }

  const title = chats.find((chat) => chat.id === current)?.title;
  const list = (
    <ChatList chats={chats} current={current} onDeleted={refreshChats} />
  );

  return (
    <div
      // On wider screens the chat fills what is left of the window below
      // the top bar, and scrolls inside itself; the page around it doesn't.
      // 8.25rem is the top bar plus the page's padding.
      className="grid gap-4 [--assistant-height:calc(100dvh-8.25rem)] md:grid-cols-[16rem_minmax(0,1fr)]"
    >
      {title ? <BreadcrumbLeaf label={title} /> : null}
      <aside className="surface hidden flex-col overflow-hidden rounded-2xl md:flex md:h-(--assistant-height) md:min-h-96">
        {list}
      </aside>
      <AssistantChat
        ready={ready}
        webSearch={webSearch}
        chatId={current}
        initial={initial}
        initialModel={initialModel}
        ask={ask}
        historyButton={
          <Sheet>
            <SheetTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-11 shrink-0 gap-1.5 text-xs md:hidden"
                />
              }
            >
              <History className="size-3.5" />
              Chats
            </SheetTrigger>
            <SheetContent side="left" className="gap-0 p-0">
              <SheetHeader className="border-b border-border p-4">
                <SheetTitle>Chats</SheetTitle>
              </SheetHeader>
              {list}
            </SheetContent>
          </Sheet>
        }
        onSaved={(id) => {
          if (id !== current) {
            setCurrent(id);
            // The address names the chat, so a reload or a bookmark comes
            // back to it; Next keeps its router in step with replaceState.
            window.history.replaceState(null, "", `${BASE}/${id}`);
          }
          void refreshChats();
        }}
      />
    </div>
  );
}

function ChatList({
  chats,
  current,
  onDeleted,
}: {
  chats: ChatSummary[];
  current: string | null;
  onDeleted: () => Promise<void>;
}) {
  const router = useRouter();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="p-3">
        <Button
          variant="outline"
          className="w-full justify-start gap-2"
          nativeButton={false}
          render={<Link href={BASE} />}
        >
          <MessageSquarePlus className="size-4" />
          New chat
        </Button>
      </div>
      {chats.length === 0 ? (
        <p className="px-4 pb-4 text-xs text-muted-foreground text-pretty">
          Your chats show up here, to read again or carry on.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
          {chats.map((chat) => (
            <li key={chat.id} className="group/chat flex items-center gap-1">
              <Link
                href={`${BASE}/${chat.id}`}
                aria-current={chat.id === current ? "page" : undefined}
                className={cn(
                  "min-h-11 min-w-0 flex-1 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted",
                  chat.id === current && "bg-muted",
                )}
              >
                <span className="flex items-center gap-1.5">
                  {chat.waiting ? (
                    <span
                      role="img"
                      aria-label="Waiting for approval"
                      className="size-1.5 shrink-0 rounded-full bg-warning"
                    />
                  ) : null}
                  <span className="truncate text-sm">{chat.title}</span>
                </span>
                <span className="block text-xs text-muted-foreground">
                  {WHEN.format(new Date(chat.updatedAt))}
                </span>
              </Link>
              <ConfirmDialog
                trigger={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-11 shrink-0 text-muted-foreground md:size-8 md:opacity-0 md:group-hover/chat:opacity-100 md:focus-visible:opacity-100"
                    aria-label={`Delete chat ${chat.title}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                }
                title="Delete this chat?"
                description="The conversation is removed. Changes it made to your records stay."
                tone="destructive"
                confirmLabel="Delete chat"
                successMessage="Chat deleted"
                action={async () => {
                  const result = await deleteAssistantChat(chat.id);
                  if (result.ok) {
                    if (chat.id === current) router.push(BASE);
                    await onDeleted();
                  }
                  return result;
                }}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One chat with the finance assistant. Reads run straight away; every
 * change the assistant wants to make waits here for the owner to approve.
 */
function AssistantChat({
  ready,
  webSearch,
  chatId,
  initial,
  initialModel,
  ask,
  historyButton,
  onSaved,
}: {
  ready: boolean;
  webSearch: boolean;
  chatId: string | null;
  initial: AssistantState;
  initialModel: AssistantModelChoice | null;
  ask: string | null;
  historyButton: React.ReactNode;
  onSaved: (chatId: string) => void;
}) {
  const id = useId();
  const [state, setState] = useState<AssistantState>(initial);
  const [model, setModel] = useState<AssistantModelChoice | null>(initialModel);
  /** On unless the viewer switched it off; available or not is `webSearch`. */
  const [web, setWeb] = useState(true);
  useEffect(() => {
    try {
      setWeb(window.localStorage.getItem(WEB_SEARCH_PREF) !== "0");
    } catch {
      // Storage blocked: web search stays on.
    }
  }, []);
  function toggleWeb(on: boolean) {
    setWeb(on);
    try {
      window.localStorage.setItem(WEB_SEARCH_PREF, on ? "1" : "0");
    } catch {
      // Storage blocked: the switch still holds for this page.
    }
  }
  const options = { webSearch: webSearch && web };
  /** A message put in the box: one a link opened the chat with, or one put
   * back after its send failed. */
  const [restore, setRestore] = useState<{ text: string } | null>(
    ask && !chatId ? { text: ask } : null,
  );
  const [failure, setFailure] = useState<string | null>(null);
  /** Approve or reject, per proposed change, until every one is decided. */
  const [decisions, setDecisions] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const [busy, startBusy] = useTransition();
  /** Replies read back from history arrive whole; only new ones animate. */
  const [seen] = useState(initial.history.length);
  const end = useRef<HTMLDivElement>(null);

  const historyLength = state.history.length;
  const pendingCount = state.pending?.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll as the chat grows
  useEffect(() => {
    const reduce = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    end.current?.scrollIntoView({
      // Finish positioning pending actions immediately, even when a previous
      // scroll is still animating as the model returns the approval list.
      behavior: pendingCount || reduce ? "instant" : "smooth",
      block: "end",
    });
  }, [historyLength, pendingCount, busy]);

  function apply(
    result: { ok: true; data: AssistantReply } | { ok: false; error: string },
  ) {
    if (result.ok) {
      setState(result.data.state);
      setDecisions(new Map());
      setFailure(null);
      onSaved(result.data.chatId);
    } else {
      setFailure(result.error);
    }
  }

  function send(text: string) {
    const asked = text.trim();
    if (!asked || busy || !ready) return;
    setFailure(null);
    // Shown straight away; the server's copy replaces it.
    const before = state;
    setState({
      history: [...before.history, { role: "user", text: asked }],
      pending: null,
    });
    startBusy(async () => {
      const result = await sendAssistantMessage(chatId, asked, model, options);
      if (!result.ok) {
        setState(before);
        setRestore({ text: asked });
      }
      apply(result);
    });
  }

  function preview(change: DashboardChange) {
    if (busy || pendingCount) return;
    startBusy(async () => {
      apply(await previewDashboardChange(chatId, change, model));
    });
  }
  const review = busy || pendingCount ? undefined : preview;
  const [quick, setQuick] = useState<(typeof panel.options)[number] | null>(
    null,
  );
  function resolve(approved: string[]) {
    if (busy || !chatId) return;
    setFailure(null);
    startBusy(async () => {
      apply(await resolveAssistantCalls(chatId, approved, model, options));
    });
  }

  /** Records decisions; once every change has one, they all go. */
  function decide(callIds: string[], approve: boolean) {
    const pending = state.pending ?? [];
    const next = new Map(decisions);
    for (const callId of callIds) next.set(callId, approve);
    setDecisions(next);
    if (pending.every((p) => next.has(p.id))) {
      resolve(pending.filter((p) => next.get(p.id)).map((p) => p.id));
    }
  }

  const results = new Map<string, AgentToolResult>();
  for (const entry of state.history) {
    if (entry.role === "tool") {
      for (const r of entry.results) results.set(r.id, r);
    }
  }
  const pendingById = new Map((state.pending ?? []).map((p) => [p.id, p]));
  const lastIndex = state.history.length - 1;
  const empty = state.history.length === 0;
  const undecided = (state.pending ?? []).filter((p) => !decisions.has(p.id));

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="surface flex min-h-[65dvh] min-w-0 flex-col overflow-hidden rounded-2xl shadow-soft md:h-(--assistant-height) md:min-h-96"
    >
      <header className="flex items-start justify-between gap-3 border-b border-border p-4">
        <div className="flex min-w-0 items-start gap-3">
          <IconTile icon={Sparkles} tone="brand" />
          <div className="min-w-0 space-y-0.5">
            <h2
              id={`${id}-title`}
              className="text-base font-semibold tracking-tight text-balance"
            >
              Ask or tell
            </h2>
            <p className="text-xs text-muted-foreground text-pretty">
              {ready
                ? "Reads your accounts, transactions, categories and settlements to answer, and proposes changes for you to approve. What it reads is sent to the AI model, single transactions and balances included."
                : "No AI model is set up. A site admin can choose one in Settings."}
            </p>
          </div>
        </div>
        {historyButton}
      </header>

      <div
        // Relative so it is the containing block of the absolutely placed
        // screen-reader regions inside replies; without it they sit at
        // their place in the conversation and stretch the whole page.
        className="relative flex-1 space-y-4 overflow-y-auto bg-background p-3 sm:p-4"
        aria-busy={busy}
      >
        {empty ? (
          <div className="space-y-3 p-1 sm:p-2">
            <p className="text-xl font-semibold tracking-tight sm:text-2xl">
              What would you like to know?
            </p>
            <label className="block text-sm">
              Open a live dashboard
              <select
                className="mt-1 min-h-11 w-full rounded-lg border bg-card px-3"
                value={quick ?? ""}
                onChange={(event) =>
                  setQuick(panel.safeParse(event.target.value).data ?? null)
                }
              >
                <option value="">Choose a view</option>
                {panel.options.map((name) => (
                  <option key={name} value={name}>
                    {panelLabels[name]}
                  </option>
                ))}
              </select>
            </label>
            {quick ? (
              <FinanceDashboard
                key={quick}
                layout={{ title: panelLabels[quick], panels: [quick] }}
                active
                preview={review}
                revision={0}
              />
            ) : null}
            {ready ? (
              <>
                <p className="text-sm text-muted-foreground text-pretty">
                  Try one of these:
                </p>
                <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  {SUGGESTIONS.map((suggestion) => (
                    <li key={suggestion}>
                      <button
                        type="button"
                        className="min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-left text-sm shadow-soft transition-colors hover:bg-muted sm:w-auto"
                        onClick={() => send(suggestion)}
                      >
                        {suggestion}
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}

        {state.history.map((entry, index) => (
          <Entry
            // The history only ever grows, so a position names one entry.
            // biome-ignore lint/suspicious/noArrayIndexKey: append-only list
            key={index}
            entry={entry}
            preview={review}
            active={index === lastIndex}
            revision={historyLength}
            results={results}
            pending={index === lastIndex ? pendingById : null}
            decisions={decisions}
            onDecide={busy ? undefined : decide}
            fresh={index >= seen}
            running={busy && index === lastIndex}
          />
        ))}

        {undecided.length > 1 && !busy ? (
          <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="flex items-center gap-2 text-sm">
              <ShieldCheck className="size-4 shrink-0 text-warning" />
              {undecided.length} changes waiting for you
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 flex-1 sm:flex-none"
                onClick={() =>
                  decide(
                    undecided.map((p) => p.id),
                    false,
                  )
                }
              >
                Reject all
              </Button>
              <Button
                type="button"
                className="min-h-11 flex-1 sm:flex-none"
                onClick={() =>
                  decide(
                    undecided.map((p) => p.id),
                    true,
                  )
                }
              >
                Approve all
              </Button>
            </div>
          </div>
        ) : null}

        {busy ? (
          <p
            role="status"
            className="max-w-[85%] rounded-2xl rounded-bl-md bg-card px-4 py-3 text-sm text-muted-foreground shadow-soft"
          >
            <Working />
          </p>
        ) : null}

        {state.error && !busy ? (
          <p
            role="alert"
            className="flex max-w-[85%] items-start gap-2 rounded-2xl rounded-bl-md border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0" />
            {state.error}
          </p>
        ) : null}

        {failure ? (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between"
          >
            <span className="flex items-start gap-2">
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              {failure}
            </span>
          </div>
        ) : null}
        <div ref={end} />
      </div>

      <div className="border-t border-border p-3">
        <AssistantComposer
          placeholder={
            state.pending
              ? "Or say what to change instead…"
              : "Ask about your money, or say what to record…"
          }
          busy={busy}
          disabled={!ready}
          onSend={send}
          restore={restore}
          webSearch={
            webSearch
              ? { on: web, onChange: toggleWeb, disabled: !ready || busy }
              : undefined
          }
          picker={
            <AssistantModelPicker
              value={model}
              onChange={setModel}
              disabled={!ready || busy}
            />
          }
        />
      </div>
    </section>
  );
}

type ToolCallStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "waiting_approval"
  | "approved"
  | "rejected";

type ToolCall = {
  id: string;
  name: string;
  read: boolean;
  status: ToolCallStatus;
  input?: unknown;
  output?: unknown;
  error?: string;
};

/** Cycles the working lines while a reply is on its way. */
function Working() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % WORKING.length), 1800);
    return () => clearInterval(t);
  }, []);
  return <>{WORKING[i]}</>;
}

/** Whether a call only looks something up. */
function isRead(name: string): boolean {
  return (
    name === WEB_SEARCH_TOOL ||
    name.startsWith("search") ||
    name.startsWith("spending") ||
    READ_TOOL_NAMES.includes(name)
  );
}

function parsed(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

/** Where one call stands, from its result or the owner's decision. */
function callStatus(
  result: AgentToolResult | undefined,
  waiting: boolean,
  decision: boolean | undefined,
  running: boolean,
): ToolCallStatus {
  if (result) {
    if (result.content === DECLINED_RESULT) return "rejected";
    if (result.content === SKIPPED_RESULT) return "cancelled";
    return result.error ? "failed" : "completed";
  }
  if (waiting) {
    if (decision === undefined)
      return running ? "approved" : "waiting_approval";
    return decision ? "approved" : "rejected";
  }
  return running ? "running" : "cancelled";
}

function Entry({
  preview,
  active,
  revision,
  entry,
  results,
  pending,
  decisions,
  onDecide,
  fresh,
  running,
}: {
  preview?: (change: DashboardChange) => void;
  active: boolean;
  revision: number;
  entry: AgentMessage;
  results: Map<string, AgentToolResult>;
  /** The changes waiting on this turn; only the last turn has any. */
  pending: Map<string, AssistantPendingCall> | null;
  decisions: Map<string, boolean>;
  onDecide?: (callIds: string[], approve: boolean) => void;
  fresh: boolean;
  running: boolean;
}) {
  if (entry.role === "tool") return null;
  if (entry.role === "user") {
    return (
      <div className="flex justify-end">
        <Markdown className="max-w-[85%] rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-sm text-foreground [&_a]:text-accent-foreground [&_code]:bg-card/70">
          {entry.text}
        </Markdown>
      </div>
    );
  }

  const calls: ToolCall[] = entry.calls.map((call) => {
    const result = results.get(call.id);
    const waiting = pending?.get(call.id);
    return {
      id: call.id,
      name: waiting?.title ?? toolLabel(call.name),
      read: isRead(call.name),
      status: callStatus(
        result,
        Boolean(waiting),
        decisions.get(call.id),
        running,
      ),
      input: call.input,
      output: result && !result.error ? parsed(result.content) : undefined,
      error: result?.error ? result.content : undefined,
    };
  });
  const waitingIds = calls
    .filter((c) => c.status === "waiting_approval")
    .map((c) => c.id);

  return (
    <div className="space-y-3">
      {entry.text.trim() ? (
        <div className="max-w-[92%] rounded-2xl rounded-bl-md bg-card px-4 py-3 shadow-soft">
          <Markdown
            className="text-sm leading-relaxed"
            revealWords={fresh}
            renderBlock={(lang, source) => {
              if (lang !== "ui-dashboard")
                return assistantBlockRenderer(fresh)(lang, source);
              const layout = parseDashboard(source);
              return layout ? (
                <FinanceDashboard
                  layout={layout}
                  active={active}
                  preview={preview}
                  revision={revision}
                />
              ) : null;
            }}
          >
            {entry.text.trim()}
          </Markdown>
        </div>
      ) : null}
      {calls.length > 0 ? (
        <ToolSteps
          title={
            waitingIds.length > 0
              ? waitingIds.length === 1
                ? "Approve this change?"
                : `Approve these ${waitingIds.length} changes?`
              : "Steps"
          }
          calls={calls}
          pending={pending}
          onApprove={
            onDecide ? (callId) => onDecide([callId], true) : undefined
          }
          onReject={
            onDecide ? (callId) => onDecide([callId], false) : undefined
          }
        />
      ) : null}
    </div>
  );
}

const STATUS_LABEL: Record<ToolCallStatus, string> = {
  running: "Running",
  completed: "Done",
  failed: "Failed",
  cancelled: "Skipped",
  waiting_approval: "Needs your approval",
  approved: "Approved",
  rejected: "Rejected",
};

function StatusMark({ status }: { status: ToolCallStatus }) {
  const cls = "size-4 shrink-0";
  if (status === "completed" || status === "approved")
    return (
      <CircleCheck aria-hidden="true" className={cn(cls, "text-success")} />
    );
  if (status === "failed" || status === "rejected")
    return (
      <CircleX aria-hidden="true" className={cn(cls, "text-destructive")} />
    );
  if (status === "waiting_approval")
    return (
      <ShieldCheck aria-hidden="true" className={cn(cls, "text-warning")} />
    );
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full bg-muted-foreground/50",
        status === "running" && "animate-pulse motion-reduce:animate-none",
      )}
    />
  );
}

/**
 * What the assistant did this turn: changes waiting for approval sit on a
 * warning-tinted sheet with Approve and Reject; finished steps are a quiet
 * list that opens to show the details.
 */
function ToolSteps({
  title,
  calls,
  pending,
  onApprove,
  onReject,
}: {
  title: string;
  calls: ToolCall[];
  pending: Map<string, AssistantPendingCall> | null;
  onApprove?: (callId: string) => void;
  onReject?: (callId: string) => void;
}) {
  const waiting = calls.filter((c) => c.status === "waiting_approval");
  const done = calls.filter((c) => c.status !== "waiting_approval");
  return (
    <div className="max-w-[92%] space-y-2">
      {waiting.length > 0 ? (
        <section
          aria-label={title}
          className="space-y-3 rounded-2xl border border-warning/30 bg-warning/10 p-3 shadow-soft"
        >
          <h3 className="flex items-center gap-2 text-sm font-semibold text-balance">
            <ShieldCheck aria-hidden="true" className="size-4 text-warning" />
            {title}
          </h3>
          <ul className="divide-y divide-warning/20">
            {waiting.map((call) => {
              const proposal = pending?.get(call.id);
              return (
                <li
                  key={call.id}
                  className="space-y-2 py-3 first:pt-0 last:pb-0"
                >
                  <p className="text-sm font-medium text-pretty">{call.name}</p>
                  {proposal ? (
                    <ProposalDetails proposal={proposal} />
                  ) : (
                    <pre className="overflow-x-auto text-xs whitespace-pre-wrap text-muted-foreground">
                      {JSON.stringify(call.input, null, 2)}
                    </pre>
                  )}
                  {onApprove && onReject ? (
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11 flex-1 gap-1.5 sm:flex-none"
                        onClick={() => onReject(call.id)}
                      >
                        <X aria-hidden="true" className="size-4" />
                        Reject
                      </Button>
                      <Button
                        type="button"
                        className="min-h-11 flex-1 gap-1.5 sm:flex-none"
                        onClick={() => onApprove(call.id)}
                      >
                        <Check aria-hidden="true" className="size-4" />
                        Approve
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      {done.length > 0 ? (
        <ul className="divide-y divide-border rounded-2xl border border-border bg-card shadow-soft">
          {done.map((call) => {
            const detail = call.error ?? call.output ?? call.input;
            return (
              <li key={call.id}>
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
                    <StatusMark status={call.status} />
                    <span className="min-w-0 flex-1 truncate">{call.name}</span>
                    <span
                      className={cn(
                        "shrink-0 text-xs",
                        call.status === "failed" || call.status === "rejected"
                          ? "text-destructive"
                          : "text-muted-foreground",
                      )}
                    >
                      {STATUS_LABEL[call.status]}
                    </span>
                  </summary>
                  {detail !== undefined ? (
                    <pre className="max-h-60 overflow-auto px-3 pb-3 text-xs whitespace-pre-wrap text-muted-foreground">
                      {typeof detail === "string"
                        ? detail
                        : JSON.stringify(detail, null, 2)}
                    </pre>
                  ) : null}
                </details>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** A proposed change in words: names, not ids; rupees, not paise. */
function ProposalDetails({ proposal }: { proposal: AssistantPendingCall }) {
  return (
    <div className="space-y-2 text-xs">
      {proposal.destructive ? (
        <p className="flex items-center gap-1.5 font-medium text-destructive">
          <Trash2 aria-hidden="true" className="size-3.5" />
          Removes records. This can’t be undone.
        </p>
      ) : null}
      {proposal.details.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {proposal.details.map((detail) => (
            <div key={detail.label} className="contents">
              <dt className="text-muted-foreground">{detail.label}</dt>
              <dd className="wrap-break-word whitespace-pre-wrap">
                {detail.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-foreground">No details to show.</p>
      )}
    </div>
  );
}
