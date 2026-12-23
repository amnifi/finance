"use client";

import { formatDistanceToNow } from "date-fns";
import {
  KeyRound,
  Laptop,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  ShieldAlert,
  Smartphone,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Turnstile, type TurnstileHandle } from "@/components/turnstile";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient, useSession } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

type SessionRow = {
  id: string;
  token: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: Date;
};

function describeUserAgent(userAgent?: string | null) {
  if (!userAgent) return "Unknown device";
  if (/mobile/i.test(userAgent)) return "Mobile browser";
  if (/Macintosh/i.test(userAgent)) return "macOS browser";
  if (/Windows/i.test(userAgent)) return "Windows browser";
  if (/Linux/i.test(userAgent)) return "Linux browser";
  return "Browser";
}

/**
 * Listing sessions needs a fresh session: one signed in within `freshAge`
 * (Better Auth default: 24 hours). Older sessions get SESSION_NOT_FRESH.
 */
function isNotFresh(error: { code?: string }) {
  return error.code === "SESSION_NOT_FRESH";
}

export function SessionsCard({
  turnstileSiteKey,
}: {
  /** Re-authenticating is a password sign-in, so it passes Turnstile too. */
  turnstileSiteKey: string | null;
}) {
  const router = useRouter();
  const { data: currentSession } = useSession();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [reauthPending, setReauthPending] = useState(false);
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const turnstile = useRef<TurnstileHandle>(null);
  const awaitingCaptcha = turnstileSiteKey !== null && captchaToken === null;

  const load = useCallback(async () => {
    const { data, error: listError } = await authClient.listSessions();
    if (listError) {
      if (isNotFresh(listError)) {
        setStale(true);
        setError(null);
      } else {
        setError(listError.message ?? "Couldn’t load sessions.");
      }
      setSessions(null);
      return;
    }
    setStale(false);
    setError(null);
    setSessions(data ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleRefresh() {
    setRefreshing(true);
    // Stale rows with only a spinning icon as the cue used to linger through
    // the reload — show the loading skeleton instead.
    setSessions(null);
    await load();
    setRefreshing(false);
  }

  async function handleReauthenticate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = currentSession?.user.email;
    if (!email || awaitingCaptcha) return;
    const staleToken = currentSession.session.token;

    setReauthPending(true);
    setReauthError(null);
    const { error: signInError } = await authClient.signIn.email(
      { email, password },
      captchaToken
        ? { headers: { "x-captcha-response": captchaToken } }
        : undefined,
    );
    if (signInError) {
      // Each token is accepted once, whether the password was right or not.
      turnstile.current?.reset();
      setReauthError(signInError.message ?? "Couldn’t verify your password.");
      setReauthPending(false);
      return;
    }

    // Signing in minted a new, fresh session for this device. Drop the stale
    // one so it doesn't linger in the list as a second "device". Best effort:
    // if it fails, it shows up as another session the user can sign out.
    await authClient.revokeSession({ token: staleToken });

    setReauthPending(false);
    setReauthOpen(false);
    setPassword("");
    await load();
    router.refresh();
  }

  async function handleRevoke(token: string) {
    setError(null);
    const { error: revokeError } = await authClient.revokeSession({ token });
    if (revokeError) {
      return {
        ok: false as const,
        error: revokeError.message ?? "Couldn’t sign out that device.",
      };
    }
    await load();
    return { ok: true as const };
  }

  async function handleRevokeOthers() {
    setError(null);
    const { error: revokeError } = await authClient.revokeOtherSessions();
    if (revokeError) {
      return {
        ok: false as const,
        error: revokeError.message ?? "Couldn’t sign out other devices.",
      };
    }
    await load();
    router.refresh();
    return { ok: true as const };
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <IconTile icon={MonitorSmartphone} tone="teal" />
          <div className="min-w-0 space-y-1">
            <CardTitle>Active sessions</CardTitle>
            <CardDescription>
              Devices currently signed in to your account.
            </CardDescription>
          </div>
        </div>
        <ConfirmDialog
          trigger={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={(sessions?.length ?? 0) <= 1}
              className="w-full shrink-0 gap-1.5 text-xs sm:w-auto"
            >
              <LogOut className="size-3.5" />
              Sign out other devices
            </Button>
          }
          title="Sign out other devices?"
          description="Every other signed-in device is signed out. This device stays signed in."
          confirmLabel="Sign out"
          tone="destructive"
          successMessage="Other devices signed out."
          action={handleRevokeOthers}
        />
      </CardHeader>
      <CardContent className="space-y-2.5">
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

        {stale ? (
          <div className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning/10 p-3 ">
            <div className="flex min-w-0 items-start gap-3">
              <IconTile icon={ShieldAlert} tone="amber" size="sm" />
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-semibold text-foreground">
                  Confirm it’s you
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Your session is more than a day old. Re-enter your password to
                  view and manage signed-in devices.
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={refreshing}
                loading={refreshing}
                onClick={handleRefresh}
                className="w-full gap-1.5 text-xs sm:w-auto"
              >
                {!refreshing ? <RefreshCw className="size-3.5" /> : null}
                {refreshing ? "Refreshing…" : "Refresh"}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!currentSession}
                onClick={() => setReauthOpen(true)}
                className="w-full gap-1.5 text-xs sm:w-auto"
              >
                <KeyRound className="size-3.5" />
                Re-authenticate
              </Button>
            </div>
          </div>
        ) : null}

        {stale || error ? null : sessions === null ? (
          <div className="space-y-2.5">
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        ) : sessions.length === 0 ? (
          <Empty className="rounded-xl border border-dashed border-border py-8">
            <EmptyMedia variant="icon">
              <MonitorSmartphone />
            </EmptyMedia>
            <EmptyTitle>No active sessions</EmptyTitle>
            <EmptyDescription>
              You aren’t signed in anywhere right now.
            </EmptyDescription>
          </Empty>
        ) : (
          sessions.map((session) => {
            const isCurrent = session.token === currentSession?.session.token;
            const isMobile = /mobile/i.test(session.userAgent ?? "");
            return (
              <div
                key={session.id}
                className={cn(
                  "flex flex-col gap-3 rounded-xl border p-3 transition-colors sm:flex-row sm:items-center sm:justify-between",
                  isCurrent
                    ? "border-success/30 bg-success/10 "
                    : "border-border/80 bg-muted/30 hover:border-border dark:bg-muted/20",
                )}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <IconTile
                    icon={isMobile ? Smartphone : Laptop}
                    tone={isCurrent ? "emerald" : "slate"}
                    size="sm"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <p className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
                      {describeUserAgent(session.userAgent)}
                      {isCurrent && (
                        <StatusPill tone="emerald" dot pulse>
                          This device
                        </StatusPill>
                      )}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {session.ipAddress ? `${session.ipAddress} · ` : ""}
                      Signed in{" "}
                      {formatDistanceToNow(new Date(session.createdAt), {
                        addSuffix: true,
                      })}
                    </p>
                  </div>
                </div>
                {!isCurrent && (
                  <ConfirmDialog
                    trigger={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="w-full gap-1.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:w-auto "
                      >
                        <LogOut className="size-3.5" />
                        Sign out
                      </Button>
                    }
                    title="Sign out this device?"
                    description="It will have to sign in again to use your account."
                    confirmLabel="Sign out"
                    tone="destructive"
                    successMessage="Device signed out."
                    action={() => handleRevoke(session.token)}
                  />
                )}
              </div>
            );
          })
        )}
      </CardContent>

      <Dialog
        open={reauthOpen}
        onOpenChange={(next) => {
          if (reauthPending) return;
          setReauthOpen(next);
          if (!next) {
            setPassword("");
            setReauthError(null);
          }
        }}
      >
        <DialogContent>
          <form onSubmit={handleReauthenticate} className="grid gap-4">
            <DialogHeader>
              <IconTile
                icon={KeyRound}
                tone="amber"
                variant="solid"
                size="md"
                className="mb-1"
              />
              <DialogTitle>Re-authenticate</DialogTitle>
              <DialogDescription>
                Enter the password for{" "}
                <span className="font-semibold text-foreground">
                  {currentSession?.user.email}
                </span>{" "}
                to start a fresh session on this device.
              </DialogDescription>
            </DialogHeader>

            <Field>
              <FieldLabel htmlFor="reauth-password">Password</FieldLabel>
              <FieldContent>
                <Input
                  id="reauth-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  autoFocus={
                    typeof window !== "undefined" &&
                    window.matchMedia("(pointer: fine)").matches
                  }
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={reauthPending}
                />
              </FieldContent>
            </Field>
            {turnstileSiteKey ? (
              <Turnstile
                ref={turnstile}
                siteKey={turnstileSiteKey}
                action="reauthenticate"
                onToken={setCaptchaToken}
              />
            ) : null}
            {reauthError ? (
              <InlineAlert tone="error">{reauthError}</InlineAlert>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={reauthPending}
                onClick={() => setReauthOpen(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={
                  reauthPending || password.length === 0 || awaitingCaptcha
                }
                loading={reauthPending}
              >
                {reauthPending ? "Verifying…" : "Confirm password"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
