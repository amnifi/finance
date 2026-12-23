"use client";

import { Switch } from "@/components/ui/switch";

/** The "Can create a family" switch, shared by the create dialog and the
 * per-user permissions dialog. A full-height tap target, off by default. */
export function FamilyCreationToggle({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control.
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3">
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
        className="mt-0.5"
      />
      <span className="space-y-1">
        <span className="block text-sm font-medium text-foreground">
          Can create a family
        </span>
        <span className="block text-xs font-normal text-pretty text-muted-foreground">
          {disabled
            ? "Admins can always create a family."
            : "Off by default. They can still join a family they're invited to, and keep one they already own."}
        </span>
      </span>
    </label>
  );
}
