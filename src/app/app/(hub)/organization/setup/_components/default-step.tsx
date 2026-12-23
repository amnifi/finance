"use client";

import { Scale } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FamilyDefaultPicker } from "@/app/app/finance/_components/family-default-picker";
import { setFamilyDefault } from "@/app/app/finance/scope-actions";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";
import {
  neighbours,
  type SetupStep,
  setupStepHref,
} from "@/lib/family/setup-steps";
import { FamilySharingSwitch } from "../../_components/family-sharing-switch";
import { SetupFooter } from "./setup-chrome";

/** Step 3: how new spending is marked until an account or a transaction says
 * otherwise. "Ask each time" is the recommended start. */
export function DefaultStep({
  value,
  steps,
  sharingEnabled,
}: {
  value: FinanceFamilyDefault;
  steps: SetupStep[];
  /** The family's own switch (the site's is on, or the flow isn't open). */
  sharingEnabled: boolean;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { next } = neighbours(steps, 3);

  function save() {
    setError(null);
    startTransition(async () => {
      const result = await setFamilyDefault(choice);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (next) router.push(setupStepHref(next) as Route);
    });
  }

  return (
    <>
      <Card>
        <CardHeader className="flex items-start gap-3">
          <IconTile icon={Scale} tone="brand" />
          <div className="min-w-0 space-y-1">
            <CardTitle>How should new spending be marked?</CardTitle>
            <CardDescription className="text-pretty">
              Only confirmed spending is ever shared, and you can change any
              single transaction later. This is just the starting point.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <FamilySharingSwitch enabled={sharingEnabled} />
          {sharingEnabled ? null : (
            <InlineAlert tone="info">
              Family sharing is off, so this applies once you turn it on.
            </InlineAlert>
          )}
          <FamilyDefaultPicker
            value={choice}
            onChange={setChoice}
            disabled={pending}
          />
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        </CardContent>
      </Card>
      <SetupFooter
        step={3}
        steps={steps}
        primary={
          <Button
            type="button"
            variant="accent"
            className="h-11 sm:h-9"
            loading={pending}
            onClick={save}
          >
            Save and continue
          </Button>
        }
      />
    </>
  );
}
