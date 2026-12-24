"use client";

import {
  ArrowDownToLine,
  ImageOff,
  Paperclip,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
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
import type { MailImportState } from "@/lib/finance/mail-queries";
import { financeDayKey, formatDayWithYear } from "@/lib/finance/model";
import type { GmailMessageDetail } from "@/lib/google/gmail";
import { cn } from "@/lib/utils";
import {
  type MailSearchMessage,
  processSelectedMail,
  readMail,
} from "../mail/actions";
import { MailAvatar } from "./mail-avatar";
import {
  describeImport,
  displayName,
  REVIEW_HREF,
  STATE_PILL,
  selectable,
  timeFormat,
} from "./mail-results";

/**
 * The message HTML runs in a sandboxed frame with no scripts, and a CSP that
 * blocks remote images until asked: a tracking pixel would otherwise tell the
 * sender the mail was read from here.
 */
function emailDocument(html: string, remoteImages: boolean): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: cid:${remoteImages ? " https: http:" : ""}`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{margin:12px;font-family:system-ui,sans-serif;font-size:14px;color:#111;background:#fff;word-wrap:break-word}img{max-width:100%;height:auto}table{max-width:100%}</style></head><body>${html}</body></html>`;
}

export function MailMessageSheet({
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
    ? "Already imported through another Gmail account"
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
                ? `${STATE_PILL[state.status].label} · other account`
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
