"use client";

import { StatusPill } from "@/components/brand/primitives";
import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";
import { FAMILY_DEFAULT_HINT, FAMILY_DEFAULTS } from "./family-default-options";

/**
 * The three answers to "how is new spending marked?" as radio cards with what
 * each means. One component for the Family default dialog, the family setup
 * step and the Family page, so the wording and the touch targets never drift.
 */
export function FamilyDefaultPicker({
  value,
  onChange,
  disabled = false,
  name = "familyDefault",
}: {
  value: FinanceFamilyDefault;
  onChange: (value: FinanceFamilyDefault) => void;
  disabled?: boolean;
  name?: string;
}) {
  return (
    <fieldset className="grid min-w-0 gap-2" disabled={disabled}>
      <legend className="sr-only">New spending</legend>
      {FAMILY_DEFAULTS.map((option) => (
        <label
          key={option.value}
          className="flex min-h-14 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 transition-colors has-checked:border-primary has-checked:bg-accent/40 has-focus-visible:ring-2 has-focus-visible:ring-ring"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="mt-1 size-4 shrink-0 accent-primary"
          />
          <span className="min-w-0 space-y-1">
            <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
              {option.label}
              {option.value === "ask" ? (
                <StatusPill tone="emerald">Recommended</StatusPill>
              ) : null}
            </span>
            <span className="block text-xs text-pretty text-muted-foreground">
              {FAMILY_DEFAULT_HINT[option.value]}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
