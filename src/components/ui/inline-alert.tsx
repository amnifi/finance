import {
  CircleCheckIcon,
  InfoIcon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type * as React from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

const TONE_VARIANT = {
  error: "destructive",
  warning: "warning",
  info: "default",
  success: "success",
} as const;

const TONE_ICON = {
  error: OctagonXIcon,
  warning: TriangleAlertIcon,
  info: InfoIcon,
  success: CircleCheckIcon,
} as const;

export type InlineAlertTone = keyof typeof TONE_VARIANT;

/**
 * Compact inline status message, replacing the ~24 hand-rolled inline `<p>`
 * errors and amber notice boxes across the app. `error`/`warning` announce
 * as `role="alert"`; `info`/`success` as `role="status"`.
 */
export function InlineAlert({
  tone,
  title,
  icon = true,
  className,
  children,
}: {
  tone: InlineAlertTone;
  title?: React.ReactNode;
  /** Set false to omit the leading icon. */
  icon?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const Icon = TONE_ICON[tone];
  const role = tone === "error" || tone === "warning" ? "alert" : "status";

  return (
    <Alert variant={TONE_VARIANT[tone]} role={role} className={className}>
      {icon ? <Icon /> : null}
      {title ? <AlertTitle>{title}</AlertTitle> : null}
      {children ? <AlertDescription>{children}</AlertDescription> : null}
    </Alert>
  );
}
