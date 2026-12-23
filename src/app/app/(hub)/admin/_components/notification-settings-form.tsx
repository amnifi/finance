"use client";

import { Bell } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import type { NotificationSettings } from "@/lib/settings/notifications";
import { saveNotificationSettings } from "../settings-actions";
import {
  SettingsCardHeader,
  SettingsFormFooter,
  SettingsToggleRow,
} from "./settings-card";

export function NotificationSettingsForm({
  settings,
}: {
  settings: NotificationSettings;
}) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [emailEnabled, setEmailEnabled] = useState(settings.emailEnabled);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData();
    formData.set("emailEnabled", emailEnabled ? "1" : "0");
    setError(null);
    startTransition(async () => {
      const result = await saveNotificationSettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: "Notification settings saved" });
    });
  }

  return (
    <Card className="h-full">
      <SettingsCardHeader
        icon={Bell}
        tone="sky"
        title="Notifications"
        description="Alert emails the app sends to account owners."
        status={
          <StatusPill tone={emailEnabled ? "emerald" : "amber"} dot>
            {emailEnabled ? "Enabled" : "Paused"}
          </StatusPill>
        }
      />

      <CardContent className="flex flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
          <SettingsToggleRow
            id={`${id}-email`}
            title="Email notifications"
            description="Alerts for storage connectors needing reauth and finance events across every account."
            checked={emailEnabled}
            onCheckedChange={setEmailEnabled}
          />

          <div className="mt-auto">
            <SettingsFormFooter
              error={error}
              hint="Verification and email-change emails always send so sign-in keeps working."
            >
              <Button
                type="submit"
                size="sm"
                loading={pending}
                className="w-full text-xs sm:w-auto"
              >
                {pending ? "Saving…" : "Save notification settings"}
              </Button>
            </SettingsFormFooter>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
