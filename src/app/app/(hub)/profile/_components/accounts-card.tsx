"use client";

import { KeyRound, Link2 } from "lucide-react";
import { useEffect, useState } from "react";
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
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";

type AccountRow = {
  id: string;
  provider: string;
  createdAt: Date;
};

function providerLabel(provider: string) {
  if (provider === "credential") return "Email & password";
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/**
 * Sign-in methods on this account, and a button to add Google when the
 * install offers it and it isn't linked yet. Linking always works, whatever
 * the sign-up switch says: it adds a way in to an account that exists.
 */
export function AccountsCard({ googleEnabled }: { googleEnabled: boolean }) {
  const [accounts, setAccounts] = useState<AccountRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);

  async function connectGoogle() {
    setLinking(true);
    setError(null);
    const { error: linkError } = await authClient.linkSocial({
      provider: "google",
      callbackURL: "/app/profile",
      errorCallbackURL: "/app/profile",
    });
    // On success the browser is already on its way to Google.
    if (linkError) {
      setLinking(false);
      setError(linkError.message ?? "Couldn’t connect Google.");
    }
  }

  const canLinkGoogle =
    googleEnabled &&
    accounts !== null &&
    !accounts.some((account) => account.provider === "google");

  useEffect(() => {
    authClient
      .listAccounts()
      .then(({ data, error: listError }) => {
        if (listError) {
          setError(listError.message ?? "Couldn’t load connected accounts.");
          return;
        }
        setAccounts(
          (data ?? []).map((account) => ({
            id: account.id,
            provider: account.providerId,
            createdAt: account.createdAt,
          })),
        );
      })
      .catch(() => {
        // Unhandled rejection used to leave this card on its skeleton
        // forever — surface it instead.
        setError("Couldn’t load connected accounts.");
      });
  }, []);

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={Link2} tone="fuchsia" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Connected accounts</CardTitle>
          <CardDescription>
            Sign-in methods linked to your Finance account.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <InlineAlert tone="error">{error}</InlineAlert>
        ) : accounts === null ? (
          <Skeleton className="h-14 w-full rounded-xl" />
        ) : accounts.length === 0 ? (
          <Empty className="rounded-xl border border-dashed border-border py-8">
            <EmptyMedia variant="icon">
              <Link2 />
            </EmptyMedia>
            <EmptyTitle>No connected accounts</EmptyTitle>
            <EmptyDescription>
              No sign-in methods are linked to this account yet.
            </EmptyDescription>
          </Empty>
        ) : (
          accounts.map((account) => (
            <div
              key={account.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/30 p-3 dark:bg-muted/20"
            >
              <div className="flex min-w-0 items-center gap-3">
                <IconTile
                  icon={account.provider === "credential" ? KeyRound : Link2}
                  tone={
                    account.provider === "credential" ? "indigo" : "fuchsia"
                  }
                  size="xs"
                />
                <p className="truncate text-xs font-semibold text-foreground">
                  {providerLabel(account.provider)}
                </p>
              </div>
              <StatusPill tone="emerald" dot>
                Active
              </StatusPill>
            </div>
          ))
        )}
        {canLinkGoogle ? (
          <Button
            type="button"
            variant="outline"
            onClick={connectGoogle}
            loading={linking}
            className="w-full pointer-coarse:min-h-11 sm:w-auto"
          >
            {linking ? "Opening Google…" : "Connect Google"}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
