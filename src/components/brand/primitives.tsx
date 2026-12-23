import type { LucideIcon } from "lucide-react";
import type * as React from "react";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { cn } from "@/lib/utils";
import { type Tone, toneDot, tonePill, toneSoft } from "./tone";

const TILE_SIZES = {
  xs: "size-7 rounded-lg [&_svg]:size-3.5",
  sm: "size-9 rounded-xl [&_svg]:size-4",
  md: "size-11 rounded-xl [&_svg]:size-5",
  lg: "size-14 rounded-2xl [&_svg]:size-6",
} as const;

/** Rounded, coloured square holding a single icon. */
export function IconTile({
  icon: Icon,
  tone = "brand",
  size = "sm",
  className,
}: {
  icon: LucideIcon;
  tone?: Tone;
  /** @deprecated every tile is soft now; accepted so callers compile. */
  variant?: "soft" | "solid";
  size?: keyof typeof TILE_SIZES;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        TILE_SIZES[size],
        // One tile style across the app: a soft tint with a coloured glyph.
        // `solid` is still accepted so callers need not change.
        toneSoft[tone],
        className,
      )}
    >
      <Icon />
    </span>
  );
}

/** Tinted pill with optional status dot or icon. */
export function StatusPill({
  tone = "slate",
  icon: Icon,
  dot = false,
  pulse = false,
  title,
  role,
  className,
  children,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  dot?: boolean;
  pulse?: boolean;
  title?: string;
  /** `status` makes a pill whose text changes announce itself politely. */
  role?: "status";
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      title={title}
      role={role}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs font-semibold",
        tonePill[tone],
        className,
      )}
    >
      {dot ? (
        <span className="relative flex size-1.5">
          {pulse ? (
            <span
              className={cn(
                "absolute inline-flex size-full animate-ping rounded-full opacity-60",
                toneDot[tone],
              )}
            />
          ) : null}
          <span
            className={cn(
              "relative inline-flex size-1.5 rounded-full",
              toneDot[tone],
            )}
          />
        </span>
      ) : null}
      {Icon ? <Icon className="size-3" /> : null}
      {children}
    </span>
  );
}

/** Top-of-page block. The breadcrumb and the tab title already name the
 * page, so the title is kept for screen readers only and the icon and
 * description are not shown: the page starts with its content. A page's
 * badge and actions still get a compact row when it has any. `icon`,
 * `tone`, `eyebrow` and `description` are accepted so callers need not
 * change, and are not rendered. */
export function PageHeader({
  title,
  badge,
  actions,
  className,
}: {
  icon?: LucideIcon;
  tone?: Tone;
  /** @deprecated no longer rendered — breadcrumbs carry this context now. */
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  /** @deprecated no longer rendered. */
  description?: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  const heading = <h1 className="sr-only">{title}</h1>;
  if (!badge && !actions) return heading;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3",
        className,
      )}
    >
      {heading}
      {badge ? <div className="flex items-center gap-2">{badge}</div> : null}
      {actions ? (
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          {actions}
        </div>
      ) : null}
    </div>
  );
}

/** Section title row used between blocks on a page. */
export function SectionHeader({
  icon,
  tone = "indigo",
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  tone?: Tone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        {icon ? <IconTile icon={icon} tone={tone} size="sm" /> : null}
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight text-balance text-foreground">
            {title}
          </h2>
          {description ? (
            <p className="text-xs text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
      </div>
      {action ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {action}
        </div>
      ) : null}
    </div>
  );
}

/** Metric tile, the same anatomy as the Finance figure tiles: a label
 * (with a small soft icon when given), the figure right-aligned, a caption
 * under it. */
export function StatCard({
  icon,
  tone = "brand",
  label,
  value,
  unit,
  caption,
  className,
}: {
  icon?: LucideIcon;
  tone?: Tone;
  label: string;
  value: React.ReactNode;
  unit?: React.ReactNode;
  caption?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "surface flex min-h-32 min-w-0 flex-col rounded-2xl p-4",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        {icon ? <IconTile icon={icon} tone={tone} size="xs" /> : null}
        <p className="min-w-0 text-xs font-semibold text-muted-foreground">
          {label}
        </p>
      </div>
      <p className="mt-3 text-right text-[22px] leading-tight font-bold tracking-tight text-foreground tabular-nums sm:text-2xl">
        {value}
        {unit ? (
          <span className="ml-1 text-sm font-medium text-muted-foreground">
            {unit}
          </span>
        ) : null}
      </p>
      {caption ? (
        <div className="mt-1 text-right text-xs text-muted-foreground">
          {caption}
        </div>
      ) : null}
    </div>
  );
}

const CALLOUT_TONE = {
  info: "brand",
  warning: "amber",
  danger: "rose",
  success: "emerald",
} as const satisfies Record<string, Tone>;

/**
 * The one banner used across the app for anything a page needs to say
 * above its content: a reconnect warning, uncategorised rows, a duplicate
 * check. A white sheet; severity shows only in the soft icon tile, never as
 * a tinted background, so every banner on every page reads the same.
 */
export function Callout({
  icon,
  tone = "info",
  title,
  description,
  actions,
  className,
  titleId,
}: {
  icon: LucideIcon;
  tone?: keyof typeof CALLOUT_TONE;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Buttons on the right; at most one solid (`accent`), the rest outline
   * or ghost. */
  actions?: React.ReactNode;
  className?: string;
  titleId?: string;
}) {
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "surface flex flex-col gap-3 rounded-2xl p-4 sm:flex-row sm:items-center sm:px-5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3 sm:items-center">
        <IconTile icon={icon} tone={CALLOUT_TONE[tone]} size="sm" />
        <div className="min-w-0">
          <h2
            id={titleId}
            className="text-sm font-semibold text-balance text-foreground"
          >
            {title}
          </h2>
          {description ? (
            <div className="mt-0.5 text-xs text-pretty text-muted-foreground">
              {description}
            </div>
          ) : null}
        </div>
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
          {actions}
        </div>
      ) : null}
    </section>
  );
}

/** Dashed placeholder for empty lists. Delegates to `ui/empty.tsx`, keeping
 * this file's own prop shape so every existing caller still compiles. */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  headingLevel,
  className,
}: {
  icon: LucideIcon;
  tone?: Tone;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  /** Expose the title as a heading at this level, for a page whose only
   * content is the empty state (not-found, offline, errors). */
  headingLevel?: 1 | 2 | 3;
  className?: string;
}) {
  return (
    <Empty
      className={cn(
        "rounded-2xl border border-dashed border-border",
        className,
      )}
    >
      <EmptyMedia variant="icon" className="size-14 rounded-2xl">
        <Icon className="size-6" />
      </EmptyMedia>
      <EmptyTitle
        className="text-base"
        {...(headingLevel
          ? { role: "heading", "aria-level": headingLevel }
          : null)}
      >
        {title}
      </EmptyTitle>
      {description ? (
        <EmptyDescription className="max-w-md text-sm/relaxed">
          {description}
        </EmptyDescription>
      ) : null}
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}
