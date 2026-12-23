"use client";

import { useState, useTransition } from "react";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "../actions";
import {
  adminSetFamilySharingAction,
  setFamilySharingAction,
} from "../actions";

/** What the switch tells people, shared by every place that shows it. */
export const SHARING_EXPLANATION =
  "When off, nothing is shared and the Family view is hidden. Marks and sharing choices are kept, so turning it back on restores them.";

/**
 * The "Family sharing" switch: a full-height tap target that saves at once.
 * The family's owner changes their own family's (no `familyId`); a site admin
 * names the family. Anyone else sees the state without being able to change
 * it (`readOnly`). The server decides who may; this only reflects it.
 */
export function FamilySharingSwitch({
  enabled,
  familyId,
  readOnly = false,
  compact = false,
  onChanged,
}: {
  enabled: boolean;
  /** Set by a site admin acting on another family. */
  familyId?: string;
  readOnly?: boolean;
  /** No explanation under the label (a list row supplies its own). */
  compact?: boolean;
  onChanged?: (enabled: boolean) => void;
}) {
  const [stored, setStored] = useState(enabled);
  const [value, setValue] = useState(enabled);
  // Follow the stored value when a save elsewhere revalidates the page.
  if (stored !== enabled) {
    setStored(enabled);
    setValue(enabled);
  }
  const [pending, startTransition] = useTransition();

  function change(next: boolean) {
    const before = value;
    setValue(next);
    startTransition(async () => {
      const result: ActionResult = familyId
        ? await adminSetFamilySharingAction(familyId, next)
        : await setFamilySharingAction(next);
      if (!result.ok) {
        setValue(before);
        toast.add({ type: "error", title: result.error });
        return;
      }
      onChanged?.(next);
      toast.add({
        type: "success",
        title: next ? "Family sharing is on" : "Family sharing is off",
      });
    });
  }

  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control.
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-data-disabled:cursor-default">
      <Switch
        checked={value}
        disabled={readOnly || pending}
        onCheckedChange={(next) => change(next === true)}
        className="mt-0.5"
      />
      <span className="space-y-1">
        <span className="block text-sm font-medium text-foreground">
          Family sharing
          {readOnly ? (
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {value ? "On" : "Off"}
            </span>
          ) : null}
        </span>
        {compact ? null : (
          <span className="block text-xs font-normal text-pretty text-muted-foreground">
            {SHARING_EXPLANATION}
            {readOnly ? " Only the family’s owner can change this." : ""}
          </span>
        )}
      </span>
    </label>
  );
}
