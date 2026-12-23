import type { LucideIcon } from "lucide-react";
import type * as React from "react";
import { IconTile } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { InlineAlert } from "@/components/ui/inline-alert";
import { cn } from "@/lib/utils";

/**
 * Shared row skeleton for a connector entry: icon tile, name, an optional
 * mono subtitle, badges, an actions cluster, and error/warning text.
 * Factored out of the near-identical rows in `google-connections-panel.tsx`,
 * `connectors-panel.tsx` (local) and `s3-connectors-panel.tsx`.
 */
export function ConnectorRow({
  icon,
  tone,
  name,
  subtitle,
  subtitleMono = true,
  badges,
  actions,
  error,
  warning,
}: {
  icon: LucideIcon;
  tone: Tone;
  name: React.ReactNode;
  subtitle?: React.ReactNode;
  subtitleMono?: boolean;
  badges?: React.ReactNode;
  actions: React.ReactNode;
  error?: string | null;
  warning?: string | null;
}) {
  return (
    <li className="space-y-2 rounded-xl border border-border/70 bg-muted/30 p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <IconTile icon={icon} tone={tone} size="sm" />
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="block truncate text-sm font-semibold text-foreground">
              {name}
            </span>
            {badges ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {badges}
              </div>
            ) : null}
            {subtitle ? (
              <p
                className={cn(
                  "truncate text-xs text-muted-foreground",
                  subtitleMono && "font-mono",
                )}
              >
                {subtitle}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:justify-end">
          {actions}
        </div>
      </div>
      {warning ? (
        <InlineAlert tone="warning" className="rounded-lg py-2 text-xs">
          {warning}
        </InlineAlert>
      ) : null}
      {error ? (
        <InlineAlert tone="error" className="rounded-lg py-2 text-xs">
          {error}
        </InlineAlert>
      ) : null}
    </li>
  );
}
