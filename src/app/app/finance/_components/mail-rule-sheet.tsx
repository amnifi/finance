"use client";

import { ChevronDown, Pencil, Search, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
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
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { useIsMobile } from "@/hooks/use-mobile";
import { describeMailGroup, parseMailGroup } from "@/lib/finance/mail-query";
import { FINANCE_TIME_ZONE, financeDayKey } from "@/lib/finance/model";
import type { MailActivityRun } from "../mail/actions";
import { deleteMailQuery, setMailQueryAutomation } from "../mail/actions";
import { type SavedQueryOption, SaveQueryDialog } from "./mail-saved-queries";

/**
 * One rule in a sheet: what it finds, whether it imports by itself, what it
 * did lately, and the ways to change or remove it. Bottom sheet on a phone,
 * right drawer from `sm`.
 */
export function MailRuleSheet({
  rule,
  runs,
  onOpenChange,
  onEdit,
  onFind,
}: {
  rule: SavedQueryOption | null;
  runs: MailActivityRun[] | null;
  onOpenChange: (open: boolean) => void;
  onEdit: (rule: SavedQueryOption) => void;
  onFind: (rule: SavedQueryOption) => void;
}) {
  const mobile = useIsMobile();
  return (
    <Sheet open={rule !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side={mobile ? "bottom" : "right"}
        className="gap-0 p-0 shadow-lift data-[side=bottom]:rounded-t-2xl data-[side=bottom]:max-h-[90dvh] data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        {rule ? (
          <RuleBody
            key={rule.id}
            rule={rule}
            runs={runs}
            onClose={() => onOpenChange(false)}
            onEdit={onEdit}
            onFind={onFind}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function RuleBody({
  rule,
  runs,
  onClose,
  onEdit,
  onFind,
}: {
  rule: SavedQueryOption;
  runs: MailActivityRun[] | null;
  onClose: () => void;
  onEdit: (rule: SavedQueryOption) => void;
  onFind: (rule: SavedQueryOption) => void;
}) {
  const router = useRouter();
  const name = rule.name;
  const [renaming, setRenaming] = useState(false);
  const group = parseMailGroup(rule.conditions);

  return (
    <>
      <SheetHeader className="gap-1 border-b border-border/70 p-4 pr-12 sm:p-5 sm:pr-12">
        <div className="flex min-w-0 items-center gap-1">
          <SheetTitle className="min-w-0 truncate text-lg font-semibold">
            {name}
          </SheetTitle>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Rename ${name}`}
            className="shrink-0 text-muted-foreground"
            onClick={() => setRenaming(true)}
          >
            <Pencil />
          </Button>
        </div>
        <SheetDescription>
          Runs against every connected mailbox.
        </SheetDescription>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 sm:p-5">
        <section aria-labelledby="rule-finds" className="space-y-2">
          <h3 id="rule-finds" className="text-sm font-semibold text-balance">
            What it finds
          </h3>
          <p className="text-sm break-words text-pretty">
            {group ? describeMailGroup(group) : "Every email"}
          </p>
          <Collapsible>
            <CollapsibleTrigger className="group/gq inline-flex min-h-8 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none pointer-coarse:min-h-11">
              Show Gmail query
              <ChevronDown className="size-3.5 transition-transform group-data-[panel-open]/gq:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <p className="mt-1 rounded-xl bg-muted px-3 py-2 font-mono text-xs break-all">
                {rule.gmailQuery || "(everything)"}
              </p>
            </CollapsibleContent>
          </Collapsible>
        </section>

        <AutomationSection rule={rule} onChanged={() => router.refresh()} />

        <RecentResults ruleId={rule.id} runs={runs} />
      </div>

      <div className="grid gap-2 border-t border-border/70 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:flex sm:flex-row-reverse sm:items-center sm:p-5">
        <Button
          className="gap-1.5 pointer-coarse:min-h-11"
          onClick={() => {
            onClose();
            onFind(rule);
          }}
        >
          <Search />
          Find matches
        </Button>
        <Button
          variant="outline"
          className="pointer-coarse:min-h-11"
          onClick={() => {
            onClose();
            onEdit(rule);
          }}
        >
          Edit conditions
        </Button>
        <ConfirmDialog
          trigger={
            <Button
              variant="ghost"
              className="gap-1.5 text-destructive pointer-coarse:min-h-11 sm:mr-auto"
            >
              <Trash2 />
              Delete rule
            </Button>
          }
          tone="destructive"
          title={`Delete “${name}”?`}
          description="Only the rule goes. No mail is touched, and transactions it already imported stay."
          confirmLabel="Delete"
          successMessage="Rule deleted"
          action={async () => {
            const result = await deleteMailQuery(rule.id);
            if (result.ok) {
              onClose();
              router.refresh();
            }
            return result;
          }}
        />
      </div>

      {renaming ? (
        <SaveQueryDialog
          open
          onOpenChange={(open) => {
            if (!open) setRenaming(false);
          }}
          mode="rename"
          initialName={name}
          savedId={rule.id}
          conditions={rule.conditions}
          onSaved={(_id) => {
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Two switches that save as they flip. Turning on "confirm without review"
 * moves balances with nobody checking, so it asks first.
 */
function AutomationSection({
  rule,
  onChanged,
}: {
  rule: SavedQueryOption;
  onChanged: () => void;
}) {
  const [autoImport, setAutoImport] = useState(rule.autoImport);
  const [autoConfirm, setAutoConfirm] = useState(
    rule.autoImport && rule.autoConfirm,
  );
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [pending, startTransition] = useTransition();

  function save(nextImport: boolean, nextConfirm: boolean) {
    setError(null);
    const before = { autoImport, autoConfirm };
    setAutoImport(nextImport);
    setAutoConfirm(nextConfirm);
    startTransition(async () => {
      const result = await setMailQueryAutomation({
        id: rule.id,
        autoImport: nextImport,
        autoConfirm: nextImport && nextConfirm,
      });
      if (!result.ok) {
        setAutoImport(before.autoImport);
        setAutoConfirm(before.autoConfirm);
        setError(result.error);
        return;
      }
      onChanged();
      toast.add({
        type: "success",
        title: !nextImport
          ? "Automation off"
          : nextConfirm
            ? "Automation on — matching alerts will update balances without review"
            : "Automation on — matching alerts wait in review",
      });
    });
  }

  return (
    <section aria-labelledby="rule-automation" className="space-y-3">
      <h3 id="rule-automation" className="text-sm font-semibold text-balance">
        Automation
      </h3>

      <div className="space-y-1">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <Label htmlFor="rule-auto-import" className="text-sm">
            Import new mail automatically
          </Label>
          <Switch
            id="rule-auto-import"
            checked={autoImport}
            disabled={pending}
            onCheckedChange={(next) => save(next, next ? autoConfirm : false)}
          />
        </div>
        <p className="text-xs text-muted-foreground text-pretty">
          Runs as mail arrives, looking back two days. Matching emails become
          transactions waiting for review, as the Import button makes them.
        </p>
      </div>

      <div className="space-y-1">
        <div className="flex min-h-11 items-center justify-between gap-3">
          <Label htmlFor="rule-auto-confirm" className="text-sm">
            Confirm them without review
          </Label>
          <Switch
            id="rule-auto-confirm"
            checked={autoImport && autoConfirm}
            disabled={!autoImport || pending}
            onCheckedChange={(next) => {
              if (next) setAsking(true);
              else save(autoImport, false);
            }}
          />
        </div>
        <p className="text-xs text-muted-foreground text-pretty">
          Confirmed transactions move balances straight away, with nobody
          checking them first. Only mail Gmail verified as sent by an address or
          domain in the rule’s From conditions counts. Anything else, in another
          currency, or with the same amount on the same account within a day,
          still waits for review.
        </p>
      </div>

      {autoImport && autoConfirm ? (
        <InlineAlert tone="warning">
          Every matching alert will update your balances automatically. Keep
          this on only if the rule matches nothing but real transactions.
        </InlineAlert>
      ) : null}
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm without review?</AlertDialogTitle>
            <AlertDialogDescription>
              Every matching alert will update your balances automatically. Turn
              this on only if the rule matches nothing but real transactions.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep review</AlertDialogCancel>
            <AlertDialogAction onClick={() => save(true, true)}>
              Confirm automatically
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

const RESULT_LIMIT = 5;

function RecentResults({
  ruleId,
  runs,
}: {
  ruleId: string;
  runs: MailActivityRun[] | null;
}) {
  // Only the viewer role gets `runs: null`; it has no log to show.
  if (runs === null) return null;

  const entries = runs
    .flatMap((run) => {
      const log = run.queries.find((q) => q.queryId === ruleId);
      return log ? [{ run, log }] : [];
    })
    .slice(0, RESULT_LIMIT);

  return (
    <section aria-labelledby="rule-results" className="space-y-2">
      <h3 id="rule-results" className="text-sm font-semibold text-balance">
        Recent results
      </h3>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground text-pretty">
          No matches yet.
        </p>
      ) : (
        <ul className="divide-y divide-border/60">
          {entries.map(({ run, log }) => (
            <li key={run.id} className="flex flex-col gap-0.5 py-2">
              <span className="text-xs text-muted-foreground">
                {formatWhen(run.startedAt)} · {run.mailboxEmail}
              </span>
              <span className="text-sm">{countsLine(log)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function countsLine(log: {
  imported: number;
  confirmed: number;
  skipped: number;
  failed: number;
}): string {
  const parts = [
    log.imported > 0 && `${log.imported} imported`,
    log.confirmed > 0 && `${log.confirmed} confirmed`,
    log.skipped > 0 && `${log.skipped} skipped`,
    log.failed > 0 && `${log.failed} failed`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Nothing new";
}

function formatWhen(iso: string): string {
  const at = new Date(iso);
  const time = at
    .toLocaleTimeString("en-IN", {
      hour: "numeric",
      minute: "2-digit",
      timeZone: FINANCE_TIME_ZONE,
    })
    .toLowerCase();
  const dayNumber = (d: Date) => Date.parse(`${financeDayKey(d)}T00:00:00Z`);
  const days = Math.round((dayNumber(new Date()) - dayNumber(at)) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${at.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: FINANCE_TIME_ZONE })}, ${time}`;
}
