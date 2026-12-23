/**
 * Colour tones shared by icon tiles, status pills and stat cards. Names are
 * kept for callers; every class comes from the Postmark tokens so light and
 * dark both work. indigo/violet/sky read as letter blue (info), emerald as
 * post green (success), teal as chart teal, amber/orange as ochre (warning),
 * rose as destructive, fuchsia as chart rose, slate as muted.
 */
export type Tone =
  | "brand"
  | "indigo"
  | "violet"
  | "fuchsia"
  | "rose"
  | "orange"
  | "amber"
  | "emerald"
  | "teal"
  | "sky"
  | "slate";

/** Soft tinted background + coloured foreground, for icon tiles. */
export const toneSoft: Record<Tone, string> = {
  brand:
    "bg-accent text-accent-foreground ring-1 ring-inset ring-accent-foreground/15",
  indigo: "bg-info/10 text-info ring-1 ring-inset ring-info/20",
  violet: "bg-info/10 text-info ring-1 ring-inset ring-info/20",
  fuchsia: "bg-chart-5/10 text-chart-5 ring-1 ring-inset ring-chart-5/20",
  rose: "bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/20",
  orange: "bg-warning/10 text-warning ring-1 ring-inset ring-warning/20",
  amber: "bg-warning/10 text-warning ring-1 ring-inset ring-warning/20",
  emerald: "bg-success/10 text-success ring-1 ring-inset ring-success/20",
  teal: "bg-chart-4/10 text-chart-4 ring-1 ring-inset ring-chart-4/20",
  sky: "bg-info/10 text-info ring-1 ring-inset ring-info/20",
  slate:
    "bg-muted-foreground/10 text-muted-foreground ring-1 ring-inset ring-muted-foreground/20",
};

/** Flat solid fill with contrasting foreground, for hero/feature tiles. */
export const toneSolid: Record<Tone, string> = {
  brand: "bg-primary text-primary-foreground",
  indigo: "bg-info text-info-foreground",
  violet: "bg-info text-info-foreground",
  fuchsia: "bg-chart-5 text-white",
  rose: "bg-destructive text-destructive-foreground",
  orange: "bg-warning text-warning-foreground",
  amber: "bg-warning text-warning-foreground",
  emerald: "bg-success text-success-foreground",
  teal: "bg-chart-4 text-white",
  sky: "bg-info text-info-foreground",
  slate: "bg-muted-foreground text-background",
};

/** Pill/badge styling: tinted fill, border and text. */
export const tonePill: Record<Tone, string> = {
  brand: "border-primary/25 bg-primary/10 text-primary",
  indigo: "border-info/25 bg-info/10 text-info",
  violet: "border-info/25 bg-info/10 text-info",
  fuchsia: "border-chart-5/25 bg-chart-5/10 text-chart-5",
  rose: "border-destructive/25 bg-destructive/10 text-destructive",
  orange: "border-warning/25 bg-warning/10 text-warning",
  amber: "border-warning/25 bg-warning/10 text-warning",
  emerald: "border-success/25 bg-success/10 text-success",
  teal: "border-chart-4/25 bg-chart-4/10 text-chart-4",
  sky: "border-info/25 bg-info/10 text-info",
  slate:
    "border-muted-foreground/25 bg-muted-foreground/10 text-muted-foreground",
};

/** Dot colour for live/status indicators. */
export const toneDot: Record<Tone, string> = {
  brand: "bg-primary",
  indigo: "bg-info",
  violet: "bg-info",
  fuchsia: "bg-chart-5",
  rose: "bg-destructive",
  orange: "bg-warning",
  amber: "bg-warning",
  emerald: "bg-success",
  teal: "bg-chart-4",
  sky: "bg-info",
  slate: "bg-muted-foreground/60",
};

/** Progress-bar fill, applied to the indicator via `[&_[data-slot=progress-indicator]]`. */
export const toneBar: Record<Tone, string> = {
  brand: "[&_[data-slot=progress-indicator]]:bg-primary",
  indigo: "[&_[data-slot=progress-indicator]]:bg-info",
  violet: "[&_[data-slot=progress-indicator]]:bg-info",
  fuchsia: "[&_[data-slot=progress-indicator]]:bg-chart-5",
  rose: "[&_[data-slot=progress-indicator]]:bg-destructive",
  orange: "[&_[data-slot=progress-indicator]]:bg-warning",
  amber: "[&_[data-slot=progress-indicator]]:bg-warning",
  emerald: "[&_[data-slot=progress-indicator]]:bg-success",
  teal: "[&_[data-slot=progress-indicator]]:bg-chart-4",
  sky: "[&_[data-slot=progress-indicator]]:bg-info",
  slate: "[&_[data-slot=progress-indicator]]:bg-muted-foreground",
};

/** Load-based tone: calm under 70%, warning to 85%, hot above. */
export function usageTone(percent: number): Tone {
  if (percent > 85) return "rose";
  if (percent > 70) return "amber";
  return "emerald";
}
