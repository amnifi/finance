import type { LucideIcon } from "lucide-react";
import type * as React from "react";
import { IconTile } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** Shared header for site-settings cards: icon tile, title, description,
 * and a right-aligned live status pill. */
export function SettingsCardHeader({
  icon,
  tone,
  title,
  description,
  status,
}: {
  icon: LucideIcon;
  tone: Tone;
  title: React.ReactNode;
  description: React.ReactNode;
  status?: React.ReactNode;
}) {
  return (
    <CardHeader className="flex flex-col gap-3 border-b border-border/60 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <IconTile icon={icon} tone={tone} size="sm" />
        <div className="min-w-0 space-y-1">
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </div>
      {status ? (
        <div className="flex shrink-0 items-center">{status}</div>
      ) : null}
    </CardHeader>
  );
}

/** Framed switch row with title, description, and 44px-friendly tap surface. */
export function SettingsToggleRow({
  id,
  title,
  description,
  checked,
  onCheckedChange,
  disabled = false,
  className,
}: {
  id: string;
  title: React.ReactNode;
  description: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-14 items-start justify-between gap-4 rounded-xl border border-border/80 bg-muted/30 p-3.5 transition-colors dark:bg-muted/20",
        checked && "border-primary/25 bg-accent/35 dark:bg-accent/20",
        className,
      )}
    >
      <div className="min-w-0 space-y-1">
        <Label
          htmlFor={id}
          className="cursor-pointer text-sm font-semibold text-foreground"
        >
          {title}
        </Label>
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className="mt-0.5 shrink-0"
      />
    </div>
  );
}

/** Bordered card-form footer: inline error or subtle hint on the left,
 * action buttons on the right. */
export function SettingsFormFooter({
  error,
  hint,
  children,
}: {
  error?: string | null;
  hint?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-3 border-t border-border/60 pt-4">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
        {hint ? (
          <p className="text-xs text-pretty text-muted-foreground">{hint}</p>
        ) : (
          <span />
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          {children}
        </div>
      </div>
    </div>
  );
}
