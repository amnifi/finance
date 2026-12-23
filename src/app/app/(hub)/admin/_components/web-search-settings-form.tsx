"use client";

import { Globe, PlugZap, ShieldCheck } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { WebSearchStatus } from "@/lib/settings/web-search";
import { saveWebSearchSettings, testWebSearch } from "../settings-actions";
import {
  SettingsCardHeader,
  SettingsFormFooter,
  SettingsToggleRow,
} from "./settings-card";

/**
 * Web search's on/off switch, and where searches go. The instance and its
 * credentials come from the SEARXNG_* environment variables, so they are
 * shown here, not edited.
 */
export function WebSearchSettingsForm({ status }: { status: WebSearchStatus }) {
  const id = useId();
  const [saving, startSaving] = useTransition();
  const [testing, startTesting] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(status.enabled);
  const configured = status.problem === null;

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData();
    formData.set("enabled", enabled ? "1" : "0");
    setError(null);
    startSaving(async () => {
      const result = await saveWebSearchSettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: "Web search settings saved" });
    });
  }

  function onTest() {
    setError(null);
    setTested(null);
    startTesting(async () => {
      const result = await testWebSearch();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setTested(
        result.data.results
          ? `Search works: ${result.data.results} results${
              result.data.first ? `, first “${result.data.first}”` : ""
            }.`
          : "The server answered, but with no results. Its engines may be rate-limited.",
      );
    });
  }

  const rows: { label: string; value: string }[] = configured
    ? [
        { label: "SearXNG", value: status.baseUrl ?? "" },
        {
          label: "Sign-in",
          value: status.tokenUrl
            ? `${status.clientId} at ${status.tokenUrl}`
            : "None (private network)",
        },
      ]
    : [];

  return (
    <Card className="h-full">
      <SettingsCardHeader
        icon={Globe}
        tone="sky"
        title="Web search"
        description="The SearXNG instance the assistant searches the web through."
        status={
          <StatusPill
            tone={!configured ? "amber" : enabled ? "emerald" : "slate"}
            dot
          >
            {!configured ? "Needs env" : enabled ? "Enabled" : "Off"}
          </StatusPill>
        }
      />

      <CardContent className="flex flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
          <SettingsToggleRow
            id={`${id}-enabled`}
            title="Let the assistant search the web"
            description="Adds a web search switch to the finance assistant. Searches go to the SearXNG instance below; the assistant is instructed to keep personal details out of queries."
            checked={enabled}
            onCheckedChange={setEnabled}
          />

          {configured ? (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheck className="size-3.5 text-muted-foreground" />
                <span>Environment target</span>
              </div>
              <dl className="divide-y divide-border/70 rounded-xl border border-border/80 bg-card text-xs">
                {rows.map((row) => (
                  <div
                    key={row.label}
                    className="grid gap-1 px-3.5 py-2.5 sm:grid-cols-[5.5rem_1fr] sm:items-center sm:gap-3"
                  >
                    <dt className="font-semibold text-muted-foreground">
                      {row.label}
                    </dt>
                    <dd className="min-w-0 break-all font-mono text-foreground">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <InlineAlert tone="warning" title="Web search isn’t set up">
              {status.problem} Set <code>SEARXNG_URL</code>, and for an instance
              behind OAuth <code>SEARXNG_TOKEN_URL</code>,{" "}
              <code>SEARXNG_CLIENT_ID</code>, <code>SEARXNG_CLIENT_SECRET</code>{" "}
              and <code>SEARXNG_SCOPE</code>, in the environment, then restart.
            </InlineAlert>
          )}

          <p className="text-xs text-pretty text-muted-foreground">
            Configured via <code>SEARXNG_*</code> environment variables so each
            deployment points at its own instance. SearXNG must allow JSON (
            <code>search.formats</code> in its <code>settings.yml</code>).
          </p>

          {tested ? <InlineAlert tone="success">{tested}</InlineAlert> : null}

          <div className="mt-auto">
            <SettingsFormFooter error={error}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!configured}
                loading={testing}
                onClick={onTest}
                className="w-full gap-1.5 text-xs sm:w-auto"
              >
                {!testing ? <PlugZap className="size-3.5" /> : null}
                {testing ? "Searching…" : "Test search"}
              </Button>
              <Button
                type="submit"
                size="sm"
                loading={saving}
                className="w-full text-xs sm:w-auto"
              >
                {saving ? "Saving…" : "Save search settings"}
              </Button>
            </SettingsFormFooter>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
