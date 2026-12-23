"use client";

import { UsersRound } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { saveFamilySettings } from "../settings-actions";
import {
  SettingsCardHeader,
  SettingsFormFooter,
  SettingsToggleRow,
} from "./settings-card";

/** The site-wide "Families" switch. On by default; off hides the feature for
 * everyone and deletes nothing. */
export function FamilySettingsForm({ enabled: stored }: { enabled: boolean }) {
  const id = useId();
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(stored);

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData();
    formData.set("enabled", enabled ? "1" : "0");
    setError(null);
    startSaving(async () => {
      const result = await saveFamilySettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: "Family settings saved" });
    });
  }

  return (
    <Card className="h-full">
      <SettingsCardHeader
        icon={UsersRound}
        tone="emerald"
        title="Families"
        description="Whether families and Family sharing exist on this install."
        status={
          <StatusPill tone={enabled ? "emerald" : "slate"} dot>
            {enabled ? "Enabled" : "Hidden"}
          </StatusPill>
        }
      />

      <CardContent className="flex flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
          <SettingsToggleRow
            id={`${id}-enabled`}
            title="Enable Families"
            description="When off, nobody can create a family, add people, or accept an invitation, and the Family menu is hidden for non-admins. Site admins can still manage membership under All families."
            checked={enabled}
            onCheckedChange={setEnabled}
          />

          <div className="mt-auto">
            <SettingsFormFooter
              error={error}
              hint="Nothing is deleted when turned off; turning Families back on restores all saved memberships and defaults."
            >
              <Button
                type="submit"
                size="sm"
                loading={saving}
                className="w-full text-xs sm:w-auto"
              >
                {saving ? "Saving…" : "Save family settings"}
              </Button>
            </SettingsFormFooter>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
