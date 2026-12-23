import { ArrowLeft } from "lucide-react";
import type { Route } from "next";
import type { ReactNode } from "react";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { buttonVariants } from "@/components/ui/button";
import {
  neighbours,
  SETUP_STEP_TITLES,
  type SetupStep,
  setupStepHref,
} from "@/lib/family/setup-steps";
import { cn } from "@/lib/utils";

/** "Step 2 of 5" and a bar of segments, one per step this person goes
 * through. Plain text plus a bar, so it fits a 375px screen. */
export function SetupProgress({
  steps,
  step,
}: {
  steps: SetupStep[];
  step: SetupStep;
}) {
  const at = steps.indexOf(step);
  return (
    <div className="space-y-2">
      <p className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground tabular-nums">
          Step {at + 1} of {steps.length}
        </span>
        <span className="min-w-0 truncate">{SETUP_STEP_TITLES[step]}</span>
      </p>
      <ol className="flex gap-1.5" aria-hidden="true">
        {steps.map((s, i) => (
          <li
            key={s}
            className={cn(
              "h-1.5 flex-1 rounded-full",
              i <= at ? "bg-primary" : "bg-muted",
            )}
          />
        ))}
      </ol>
    </div>
  );
}

const LINK = "h-11 gap-1.5 px-3 sm:h-9";

/**
 * Back, Skip and the main action. Pinned above the bottom tab bar on phones,
 * where thumbs are, and an ordinary row from `md:`. `primary` is a node so a
 * step can pass a link or a button that submits its form.
 */
export function SetupFooter({
  step,
  steps,
  skipLabel = "Skip",
  primary,
}: {
  step: SetupStep;
  steps: SetupStep[];
  /** Leave out when the step has nothing to skip. */
  skipLabel?: string | null;
  primary: ReactNode;
}) {
  const { prev, next } = neighbours(steps, step);
  return (
    <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-10 md:static md:bottom-auto">
      <div className="surface flex flex-wrap items-center justify-between gap-2 rounded-2xl p-2.5 shadow-lift md:shadow-none">
        {prev ? (
          <PendingLink
            href={setupStepHref(prev) as Route}
            className={cn(buttonVariants({ variant: "ghost" }), LINK)}
          >
            <ArrowLeft className="size-4" />
            Back
          </PendingLink>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          {skipLabel && next ? (
            <PendingLink
              href={setupStepHref(next) as Route}
              className={cn(buttonVariants({ variant: "outline" }), LINK)}
            >
              {skipLabel}
            </PendingLink>
          ) : null}
          {primary}
        </div>
      </div>
    </div>
  );
}

/** A primary-looking link for a footer. */
export function SetupNextLink({
  step,
  steps,
  children,
}: {
  step: SetupStep;
  steps: SetupStep[];
  children: ReactNode;
}) {
  const { next } = neighbours(steps, step);
  if (!next) return null;
  return (
    <PendingLink
      href={setupStepHref(next) as Route}
      className={cn(buttonVariants({ variant: "accent" }), LINK)}
    >
      {children}
    </PendingLink>
  );
}
