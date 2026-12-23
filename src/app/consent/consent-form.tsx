"use client";

import { Check, PlugZap } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { authClient } from "@/lib/auth-client";

export function ConsentForm({
  clientName,
  redirectHost,
  clientIdHost,
  accountEmail,
  scopes,
}: {
  clientName: string;
  redirectHost: string | null;
  /** Host of an https client_id (a metadata-document client), else null. */
  clientIdHost: string | null;
  accountEmail: string;
  scopes: { scope: string; label: string }[];
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [choice, setChoice] = useState<boolean | null>(null);

  function decide(accept: boolean) {
    setError(null);
    setChoice(accept);
    startTransition(async () => {
      // The oauthProviderClient plugin attaches this page's signed query, and
      // the auth client follows the `{ redirect, url }` answer back to the
      // MCP client, carrying the code or an access_denied error.
      const { error: consentError } = await authClient.$fetch(
        "/oauth2/consent",
        { method: "POST", body: { accept } },
      );
      if (consentError) {
        setError(
          consentError.message ?? "Could not record your decision. Try again.",
        );
        setChoice(null);
      }
    });
  }

  return (
    <div className="w-full space-y-6">
      <div className="space-y-4">
        {/* Never the client's own logo: anyone can register a client with any
            name and any logo URL, and loading it would both phish and tell
            that host who is looking. */}
        <IconTile icon={PlugZap} tone="brand" variant="solid" size="md" />
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-balance text-foreground break-words">
            Connect {clientName}?
          </h1>
          <p className="text-sm text-pretty text-muted-foreground break-words">
            {clientName} wants to use Finance as{" "}
            <span className="font-medium text-foreground">{accountEmail}</span>.
          </p>
        </div>
      </div>

      <InlineAlert tone="warning" title="Unverified app">
        {clientName} registered itself and has not been reviewed by Finance. Its
        name is whatever it chose to call itself. Allow it only if you just
        started connecting it yourself.
      </InlineAlert>

      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

      {scopes.length ? (
        <ul className="space-y-2">
          {scopes.map(({ scope, label }) => (
            <li key={scope} className="flex items-start gap-3 text-sm">
              <Check className="mt-0.5 size-4 shrink-0 text-emerald-500" />
              <span className="text-foreground">{label}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {redirectHost ? (
        <div className="space-y-1.5 rounded-xl border border-border/70 bg-muted/40 p-3.5 text-xs leading-relaxed text-pretty text-muted-foreground break-words">
          <p>After you decide, you will be sent to</p>
          <p className="font-mono text-base font-semibold text-foreground break-all">
            {redirectHost}
          </p>
          {clientIdHost && clientIdHost !== redirectHost ? (
            <p>
              The app identifies itself from{" "}
              <span className="font-mono text-foreground">{clientIdHost}</span>.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-3 sm:flex-row-reverse">
        <Button
          size="lg"
          className="w-full rounded-xl sm:flex-1"
          disabled={pending}
          loading={pending && choice === true}
          onClick={() => decide(true)}
        >
          Allow access
        </Button>
        <Button
          size="lg"
          variant="outline"
          className="w-full rounded-xl sm:flex-1"
          disabled={pending}
          loading={pending && choice === false}
          onClick={() => decide(false)}
        >
          Deny access
        </Button>
      </div>
    </div>
  );
}
