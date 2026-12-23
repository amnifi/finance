"use client";

import { BellRing, SlidersHorizontal, Users } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";
import { amountInputValue } from "@/lib/finance/model";
import type { FinancePrefs } from "@/lib/finance/preferences";
import { saveFinancePrefs } from "../insight-actions";
import { setFamilyDefault } from "../scope-actions";
import { FamilyDefaultPicker } from "./family-default-picker";
import { FormDialog, TextField } from "./form-dialog";
import { SwitchField } from "./settlement-sheets";

/** The thresholds behind the alerts and the small-spend view. */
export function PrefsDialog({ prefs }: { prefs: FinancePrefs }) {
  const id = useId();
  const [summary, setSummary] = useState(prefs.summaryEnabled);
  return (
    <FormDialog
      icon={BellRing}
      title="Alert settings"
      description="When to warn you. Alerts show here. Urgent ones are emailed at once; the rest come in one daily summary."
      submitLabel="Save"
      successMessage="Alert settings saved"
      action={saveFinancePrefs}
      trigger={
        <Button size="sm" variant="outline" className="gap-1.5 text-xs">
          <SlidersHorizontal />
          Alert settings
        </Button>
      }
    >
      <TextField
        id={`${id}-percent`}
        name="budgetAlertPercent"
        type="number"
        min={1}
        max={100}
        label="Warn when a budget line reaches (%)"
        defaultValue={prefs.budgetAlertPercent}
        required
      />
      <TextField
        id={`${id}-large`}
        name="largeSpendThreshold"
        inputMode="decimal"
        label="Flag a single spend of at least (₹)"
        defaultValue={amountInputValue(prefs.largeSpendThreshold)}
        required
      />
      <TextField
        id={`${id}-small`}
        name="smallSpendThreshold"
        inputMode="decimal"
        label="Count a spend as small below (₹)"
        defaultValue={amountInputValue(prefs.smallSpendThreshold)}
        hint="Small spends are added up on the Insights page, where they hide."
        required
      />
      <div className="grid gap-1 rounded-xl border border-border px-3 pb-3">
        <input
          type="hidden"
          name="summaryEnabled"
          value={summary ? "on" : "off"}
        />
        <SwitchField
          name="summaryToggle"
          label="Daily summary email"
          hint="Budget, large spends, fees and bills coming due, in one email. Overdue bills and system problems are always emailed at once."
          checked={summary}
          onChange={setSummary}
        />
        <TextField
          id={`${id}-summary-time`}
          name="summaryTime"
          type="time"
          label="Send it at"
          hint="India time. Nothing is sent on a day with nothing to report."
          defaultValue={prefs.summaryTime}
          disabled={!summary}
          required
        />
      </div>
    </FormDialog>
  );
}

/** What new spending does when its account has no default of its own. */
export function FamilyDefaultDialog({
  value,
  familyName,
}: {
  value: FinanceFamilyDefault;
  familyName: string;
}) {
  const [choice, setChoice] = useState(value);
  // A save (here or on the Family page) revalidates and hands in the stored
  // value; follow it rather than keep an older pick.
  useEffect(() => setChoice(value), [value]);
  return (
    <FormDialog
      icon={Users}
      title="Family default"
      description={`Whether new spending is shared with ${familyName}. Only confirmed spending is ever shared.`}
      submitLabel="Save"
      successMessage="Family default saved"
      action={() => setFamilyDefault(choice)}
      trigger={
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 text-xs pointer-coarse:min-h-11"
        >
          <Users />
          Family default
        </Button>
      }
    >
      <FamilyDefaultPicker value={choice} onChange={setChoice} />
    </FormDialog>
  );
}
