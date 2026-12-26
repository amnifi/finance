"use client";

import { ChevronDown, ExternalLink } from "lucide-react";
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
import { buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { CopyButton } from "@/components/ui/copy-button";
import { InlineAlert } from "@/components/ui/inline-alert";
import {
  type MailGroup,
  newRule,
  parseMailGroup,
} from "@/lib/finance/mail-query";
import { cn } from "@/lib/utils";
import type { MailboxOption } from "./mail-accounts";

/** What a mail rule's page and a statement rule's page share. */

/** Stored conditions as the builder edits them, or one blank row. */
export function startingQuery(conditions: unknown): MailGroup {
  const group = parseMailGroup(conditions);
  return group
    ? { ...group, id: "root" }
    : { type: "group", id: "root", combinator: "and", children: [newRule()] };
}

/** One numbered card of a rule's page. */
export function Step({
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
      <h3 id={id} className="mb-4 text-base font-semibold tracking-tight">
        {number}. {title}
      </h3>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

/** Over a new rule that guided setup filled in. */
export function PrefillNotice() {
  return (
    <InlineAlert tone="info" title="Filled in from guided setup">
      Nothing is saved or turned on yet. Change anything, look at the matches in
      step 2, then save.
    </InlineAlert>
  );
}

/** A question before something that can't be undone in a click. */
export function Ask({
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
export function Advanced({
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
