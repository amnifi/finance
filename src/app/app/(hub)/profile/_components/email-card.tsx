"use client";

import { AtSign, Mail, MailCheck, MailWarning, PenLine } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";

const STORAGE_KEY = "finance:pending-email-change";

/** Reads a pending-change record left by a previous visit, scoped to the
 * email it was requested from — a mismatch means the change already
 * completed (or the account's email moved on some other way) and the
 * banner should not reappear. Session-scoped rather than a server field:
 * better-auth doesn't expose an in-flight "requested new email" on the
 * session, and this only needs to survive the current tab. */
function readPendingChange(currentEmail: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { from: string; to: string };
    if (parsed.from !== currentEmail) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return parsed.to;
  } catch {
    return null;
  }
}

export function EmailCard({
  email,
  emailVerified,
}: {
  email: string;
  emailVerified: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState(false);
  const [requestedEmail, setRequestedEmail] = useState<string | null>(null);
  // sessionStorage only exists in the browser: read it after hydration so the
  // first client render matches the server's.
  useEffect(() => {
    setRequestedEmail(readPendingChange(email));
  }, [email]);

  function handleSubmit() {
    setError(null);
    const target = newEmail.trim();
    startTransition(async () => {
      const { error: changeError } = await authClient.changeEmail({
        newEmail: target,
        callbackURL: "/app/profile",
      });
      if (changeError) {
        setError(changeError.message ?? "Couldn’t request an email change.");
        return;
      }
      setRequested(true);
      setRequestedEmail(target);
      try {
        window.sessionStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ from: email, to: target }),
        );
      } catch {
        // Best effort — the dialog's own "requested" state still confirms
        // the request while it's open even if storage is unavailable.
      }
      toast.add({ type: "success", title: "Confirmation email sent." });
    });
  }

  function clearPendingChange() {
    setRequestedEmail(null);
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to clean up if storage never worked.
    }
  }

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Mail} tone="sky" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Email address</CardTitle>
          <CardDescription>
            Used to sign in and receive account notifications.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {requestedEmail ? (
          <InlineAlert tone="info" title="Email change pending">
            Change to{" "}
            <span className="font-semibold text-foreground">
              {requestedEmail}
            </span>{" "}
            is pending confirmation. Check your current inbox to approve it.{" "}
            <button
              type="button"
              onClick={clearPendingChange}
              className="rounded-sm font-semibold underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:relative pointer-coarse:py-3 pointer-coarse:before:absolute pointer-coarse:before:-inset-2 pointer-coarse:before:content-['']"
            >
              Cancel
            </button>
          </InlineAlert>
        ) : null}

        <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between dark:bg-muted/20">
          <div className="flex min-w-0 items-center gap-3">
            <IconTile icon={AtSign} tone="sky" size="xs" />
            <div className="min-w-0 space-y-1">
              <p className="truncate text-xs font-semibold text-foreground">
                {email}
              </p>
              {emailVerified ? (
                <StatusPill tone="emerald" icon={MailCheck}>
                  Verified
                </StatusPill>
              ) : (
                <StatusPill tone="amber" icon={MailWarning}>
                  Unverified
                </StatusPill>
              )}
            </div>
          </div>

          <Dialog
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) {
                setNewEmail("");
                setError(null);
                setRequested(false);
              }
            }}
          >
            <DialogTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full gap-1.5 sm:w-auto"
                />
              }
            >
              <PenLine className="size-3.5" />
              Change email
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <IconTile
                  icon={requested ? MailCheck : Mail}
                  tone={requested ? "emerald" : "sky"}
                  variant="solid"
                  size="md"
                  className="mb-1"
                />
                <DialogTitle>Change email address</DialogTitle>
                <DialogDescription>
                  {requested
                    ? "Check your current email inbox to approve this change, then confirm the new address."
                    : "We’ll send a confirmation to your current email before switching to the new one."}
                </DialogDescription>
              </DialogHeader>

              {requested ? (
                <DialogFooter>
                  <DialogClose render={<Button />}>Done</DialogClose>
                </DialogFooter>
              ) : (
                <form
                  className="contents"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!pending && newEmail.trim()) handleSubmit();
                  }}
                >
                  <Field>
                    <FieldLabel htmlFor="new-email">
                      New email address
                    </FieldLabel>
                    <FieldContent>
                      <Input
                        id="new-email"
                        name="new-email"
                        type="email"
                        autoComplete="email"
                        spellCheck={false}
                        value={newEmail}
                        onChange={(event) => setNewEmail(event.target.value)}
                        disabled={pending}
                        placeholder="you@example.com…"
                      />
                    </FieldContent>
                  </Field>
                  {error ? (
                    <InlineAlert tone="error">{error}</InlineAlert>
                  ) : null}
                  <DialogFooter>
                    <DialogClose render={<Button variant="outline" />}>
                      Cancel
                    </DialogClose>
                    <Button
                      type="submit"
                      disabled={pending || !newEmail.trim()}
                      loading={pending}
                    >
                      Send confirmation
                    </Button>
                  </DialogFooter>
                </form>
              )}
            </DialogContent>
          </Dialog>
        </div>
      </CardContent>
    </Card>
  );
}
