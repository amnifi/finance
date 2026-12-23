"use client";

import { UserPlus } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { saveSignupSettings } from "../settings-actions";
import {
  SettingsCardHeader,
  SettingsFormFooter,
  SettingsToggleRow,
} from "./settings-card";

/** The site-wide sign-up switch. Off by default: only admins create
 * accounts, and everyone who has one can still sign in. */
export function SignupSettingsForm({
  enabled: stored,
  googleConfigured,
}: {
  enabled: boolean;
  googleConfigured: boolean;
}) {
  const id = useId();
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(stored);
  // What the server holds, so the badge never claims a change that hasn't
  // been saved yet.
  const [saved, setSaved] = useState(stored);
  const dirty = enabled !== saved;

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData();
    formData.set("enabled", enabled ? "1" : "0");
    setError(null);
    startSaving(async () => {
      const result = await saveSignupSettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSaved(enabled);
      toast.add({ type: "success", title: "Sign-up settings saved" });
    });
  }

  return (
    <Card className="h-full">
      <SettingsCardHeader
        icon={UserPlus}
        tone="violet"
        title="Sign-up"
        description="Whether people can create their own account."
        status={
          <StatusPill tone={saved ? "emerald" : "slate"} dot>
            {saved ? "Open" : "Closed"}
          </StatusPill>
        }
      />

      <CardContent className="flex flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
          <SettingsToggleRow
            id={`${id}-enabled`}
            title="Allow sign-up"
            description={
              googleConfigured
                ? "Anyone can create an account with an email and password (after confirming the email) or with Google. New accounts can open Finance."
                : "Anyone can create an account with an email and password, after confirming the email. New accounts can open Finance. Google sign-up appears once GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set."
            }
            checked={enabled}
            onCheckedChange={setEnabled}
          />

          <div className="mt-auto">
            <SettingsFormFooter
              error={error}
              hint={
                dirty
                  ? "Not saved yet: press Save to apply."
                  : "When off, existing accounts still sign in, with a password or Google, and admins still create accounts under Users."
              }
            >
              <Button
                type="submit"
                size="sm"
                loading={saving}
                disabled={!dirty}
                className="w-full text-xs sm:w-auto"
              >
                {saving ? "Saving…" : "Save sign-up settings"}
              </Button>
            </SettingsFormFooter>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
