import type { LucideIcon } from "lucide-react";
import type * as React from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { CardHeader } from "@/components/ui/card";

/**
 * Shared `CardHeader` for the connector panels (`s3-connectors-panel`,
 * `google-connections-panel`): icon tile, title, count pill, description
 * and an optional action.
 */
export function PanelHeader({
  icon,
  tone,
  title,
  count,
  description,
  action,
}: {
  icon: LucideIcon;
  tone: Tone;
  title: React.ReactNode;
  /** Rendered as a `StatusPill` next to the title when set. */
  count?: number;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <CardHeader className="flex flex-row items-start justify-between gap-3">
      <div className="flex min-w-0 items-start gap-3">
        <IconTile icon={icon} tone={tone} variant="solid" size="md" />
        <div className="min-w-0 space-y-1">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight text-foreground">
            {title}
            {count != null ? (
              <StatusPill tone={tone}>{count}</StatusPill>
            ) : null}
          </h2>
          {description ? (
            <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
      </div>
      {action}
    </CardHeader>
  );
}
