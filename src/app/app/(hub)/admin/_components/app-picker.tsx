"use client";

import { Checkbox } from "@/components/ui/checkbox";
import type { AppSlug } from "@/lib/app-slugs";
import { subApps } from "@/lib/apps";

/** One checkbox per app, each a full-height tap target. Shared by the
 * create dialog and the per-user apps dialog so both read the same way. */
export function AppPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: AppSlug[];
  onChange: (next: AppSlug[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-2">
      {subApps.map((app) => (
        // biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control.
        <label
          key={app.slug}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3"
        >
          <Checkbox
            checked={value.includes(app.slug)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange(
                checked === true
                  ? [...value, app.slug]
                  : value.filter((slug) => slug !== app.slug),
              )
            }
            className="mt-0.5"
          />
          <span className="space-y-1">
            <span className="block text-sm font-medium text-foreground">
              {app.name}
            </span>
            <span className="block text-xs font-normal text-pretty text-muted-foreground">
              {app.description}
            </span>
          </span>
        </label>
      ))}
    </div>
  );
}
