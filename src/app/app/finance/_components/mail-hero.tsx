"use client";

import {
  BellRing,
  Check,
  Inbox,
  MailCheck,
  MailPlus,
  Plus,
  Search,
  Timer,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { type MailActivityRun, removeMailbox } from "../mail/actions";
import { Clock, firstLine } from "./mail-activity";
import { MailAvatar } from "./mail-avatar";

const CONNECT_HREF = "/api/integrations/google/connect?for=finance-mail";

export type MailboxOption = {
  id: string;
  email: string;
  status: string;
  lastError: string | null;
  /** Gmail push is live, so new mail is read within a minute. */
  pushing: boolean;
  /** When an automatic sync last looked, formatted on the server. */
  lastChecked: string | null;
};

/** A full-page link, not a client navigation: it ends on Google's consent screen. */
export function AddMailboxButton({
  label = "Add mailbox",
  variant = "default",
  compact = false,
  className,
}: {
  label?: string;
  variant?: "default" | "outline" | "destructive";
  compact?: boolean;
  className?: string;
}) {
  return (
    <a
      href={CONNECT_HREF}
      className={cn(
        buttonVariants({ variant, size: compact ? "sm" : "default" }),
        "gap-1.5",
        compact && "min-h-9 pointer-coarse:min-h-11",
        className,
      )}
    >
      {compact ? null : <MailPlus className="size-4" />}
      {label}
    </a>
  );
}

/** What the automation did lately, totalled on the server. */
export type MailAutomationSummary = {
  imported: number;
  confirmed: number;
  failed: number;
  troubled: number;
  /** Already formatted in the finance zone, so it renders the same twice. */
  lastRun: string | null;
};

/** The explainer shown before any mailbox is connected. */
export function MailIntro() {
  return (
    <section
      aria-label="Mail import"
      className="surface flex items-start gap-3 rounded-2xl p-4 sm:p-5"
    >
      <IconTile icon={MailCheck} tone="brand" size="md" />
      <div className="min-w-0 space-y-1">
        <h2 className="text-lg font-semibold tracking-tight text-balance">
          Turn bank alerts into transactions
        </h2>
        <p className="text-sm text-muted-foreground text-pretty">
          Find the alert emails once, save the search as a rule, and switch on
          automatic import. New alerts land in review as they arrive.
        </p>
      </div>
    </section>
  );
}

/**
 * The top of the Mail page: is the automation working? A health dot, one
 * line on how new mail reaches it, one on what it covers, and the actions
 * that leave the page (mailboxes, search, a new rule).
 */
export function MailStatusHeader({
  mailboxes,
  autoRules,
  totalRules,
  summary,
  latest,
  onSearch,
  onNewRule,
}: {
  mailboxes: MailboxOption[];
  autoRules: number;
  totalRules: number;
  /** Null when the viewer's role can't read the automation log. */
  summary: MailAutomationSummary | null;
  /** The newest automation run, or null when there is none or it isn't readable. */
  latest: MailActivityRun | null;
  onSearch: () => void;
  onNewRule: () => void;
}) {
  const [mailboxesOpen, setMailboxesOpen] = useState(false);
  const connected = mailboxes.filter((m) => m.status === "active");
  const broken = mailboxes.length - connected.length;
  const live = connected.some((m) => m.pushing);
  const off = autoRules === 0 || connected.length === 0;

  // The latest run is the truth about health: a rule being switched on says
  // nothing about whether the last check actually worked.
  const trouble = !off && latest !== null && latest.outcome !== "ok";
  const mode = off
    ? "Automation off"
    : trouble
      ? latest.outcome === "failed"
        ? "Automation is failing"
        : "Automation is stopping early"
      : live
        ? "Automation on · live via Gmail push"
        : "Automation on · checks every 15\u00a0min";
  const dot =
    broken > 0 || trouble
      ? "bg-destructive"
      : off
        ? "bg-muted-foreground/60"
        : "bg-success";

  const details = [
    `${mailboxes.length} ${mailboxes.length === 1 ? "mailbox" : "mailboxes"}`,
    `${autoRules} of ${totalRules} ${totalRules === 1 ? "rule" : "rules"} running`,
    summary?.lastRun
      ? `last run ${summary.lastRun}`
      : summary
        ? "no run yet"
        : null,
  ].filter(Boolean);

  return (
    <section
      aria-label="Automation status"
      className={cn(
        "flex flex-col gap-3 rounded-[20px] border border-border bg-hero p-4 text-hero-foreground shadow-soft sm:flex-row sm:items-center sm:justify-between sm:px-5",
        trouble || broken > 0 ? "bg-destructive/5" : off ? "" : "bg-success/5",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "mt-1.5 size-2.5 shrink-0 rounded-full",
            dot,
            dot === "bg-success" && "ring-4 ring-success/15",
          )}
        />
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold tracking-tight text-pretty">
            {mode}
          </p>
          {trouble ? (
            <p className="text-xs text-destructive text-pretty">
              Last check <Clock iso={latest.startedAt} />:{" "}
              {firstLine(latest.error) ?? "no details were recorded."}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground text-pretty">
            {details.join(" · ")}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={() => setMailboxesOpen(true)}
        >
          <Inbox />
          Mailboxes
          {broken > 0 ? (
            <span className="rounded-full bg-destructive/10 px-1.5 text-xs font-semibold text-destructive tabular-nums">
              {broken}
            </span>
          ) : null}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={onSearch}
        >
          <Search />
          Search mail
        </Button>
        <Button
          size="sm"
          className="hidden gap-1.5 md:inline-flex"
          onClick={onNewRule}
        >
          <Plus />
          New rule
        </Button>
      </div>

      <MailboxesSheet
        mailboxes={mailboxes}
        open={mailboxesOpen}
        onOpenChange={setMailboxesOpen}
      />
    </section>
  );
}

/**
 * Every connected mailbox with its state, reconnect for a broken one, remove,
 * and add. Bottom sheet on a phone, a drawer from the right on desktop. Rows
 * select a mailbox only when the caller passes `onSelect` (the search view).
 */
export function MailboxesSheet({
  mailboxes,
  open,
  onOpenChange,
  selectedId = null,
  onSelect,
}: {
  mailboxes: MailboxOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  const mobile = useIsMobile();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={mobile ? "bottom" : "right"}
        className="gap-0 p-0 shadow-lift data-[side=bottom]:rounded-t-2xl data-[side=bottom]:max-h-[85dvh] data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="border-b border-border/70 p-4 pr-12">
          <SheetTitle className="text-lg font-semibold tracking-tight text-balance">
            Mailboxes
          </SheetTitle>
          <SheetDescription>
            Gmail accounts <span translate="no">Finance</span> can read,
            read-only. Removing one revokes its access at Google.
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {mailboxes.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground text-pretty">
              No mailbox connected yet.
            </p>
          ) : (
            <ul className="grid gap-px">
              {mailboxes.map((m) => (
                <MailboxRow
                  key={m.id}
                  mailbox={m}
                  selected={m.id === selectedId}
                  onSelect={onSelect ? () => onSelect(m.id) : undefined}
                />
              ))}
            </ul>
          )}
        </div>
        <SheetFooter className="border-t border-border/70 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <AddMailboxButton label="Add mailbox" variant="outline" />
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function MailboxRow({
  mailbox,
  selected,
  onSelect,
}: {
  mailbox: MailboxOption;
  selected: boolean;
  onSelect?: () => void;
}) {
  const active = mailbox.status === "active";
  const body = (
    <>
      <span className="relative">
        <MailAvatar label={mailbox.email} id={mailbox.id} />
        {selected ? (
          <span className="absolute -right-0.5 -bottom-0.5 inline-flex size-4 items-center justify-center rounded-full bg-accent text-accent-foreground ring-2 ring-card">
            <Check className="size-2.5" strokeWidth={3} />
          </span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {mailbox.email}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {active
            ? mailbox.lastChecked
              ? `Checked ${mailbox.lastChecked}`
              : "Not checked automatically yet"
            : "Google no longer accepts this grant"}
        </span>
      </span>
      {!active ? (
        <StatusPill tone="rose" icon={TriangleAlert} className="text-xs">
          Needs reconnect
        </StatusPill>
      ) : mailbox.pushing ? (
        <StatusPill tone="emerald" icon={BellRing} className="text-xs">
          Push
        </StatusPill>
      ) : (
        <StatusPill tone="slate" icon={Timer} className="text-xs">
          Polling
        </StatusPill>
      )}
    </>
  );
  const rowClass =
    "flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl px-2.5 py-2 text-left";
  return (
    <li
      className={cn(
        "group flex min-w-0 items-center gap-1 rounded-2xl transition-colors",
        selected
          ? "bg-accent ring-1 ring-accent-foreground/20"
          : "hover:bg-muted/60",
      )}
    >
      {onSelect ? (
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className={cn(
            rowClass,
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
          )}
        >
          {body}
        </button>
      ) : (
        <div className={rowClass}>{body}</div>
      )}
      {!active ? (
        <AddMailboxButton label="Reconnect" variant="outline" compact />
      ) : null}
      <ConfirmDialog
        trigger={
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Remove ${mailbox.email}`}
            className="mr-1 text-muted-foreground"
          >
            <Trash2 />
          </Button>
        }
        tone="destructive"
        title="Remove this mailbox?"
        description={`${mailbox.email} stops being searchable here, and Finance’s access to it is revoked at Google. Nothing in the mailbox itself changes.`}
        confirmLabel="Remove"
        successMessage="Mailbox removed"
        action={() => removeMailbox(mailbox.id)}
      />
    </li>
  );
}
