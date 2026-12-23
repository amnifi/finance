"use client";

/**
 * From Motiq (https://motiq.dev), installed as editable source.
 * MIT License, Copyright (c) Mahammad Rustamov.
 * https://github.com/RMahammad/motiq/blob/main/LICENSE
 *
 * Ported from Radix Accordion to Base UI Accordion, the primitive layer the
 * rest of this app is built on. Base UI measures the panel into
 * `--accordion-panel-height` and holds it mounted until its transition
 * ends, so the reveal is a CSS transition here rather than a Motion one.
 * Only opacity animates: height is a layout property, so the panel takes its
 * full height at once and fades in and out over it.
 */

import { Accordion as AccordionPrimitive } from "@base-ui/react/accordion";

import { cn } from "@/lib/utils";

/**
 * AnimatedAccordion — Base UI Accordion with a height/opacity reveal and a
 * rotating chevron.
 *
 * Accessibility: Base UI owns the trigger button semantics, `aria-expanded`,
 * keyboard interaction, single/multiple modes, and disabled state —
 * untouched. The chevron is decorative (`aria-hidden`). Under
 * `prefers-reduced-motion` open/close is instant.
 */
export function AnimatedAccordion(props: AccordionPrimitive.Root.Props) {
  return <AccordionPrimitive.Root {...props} />;
}

export function AnimatedAccordionItem({
  className,
  ...props
}: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      className={cn(
        "border-b border-[var(--color-border,#e4e7ec)] last:border-b-0",
        className,
      )}
      {...props}
    />
  );
}

export function AnimatedAccordionTrigger({
  className,
  children,
  ...props
}: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="flex min-w-0">
      <AccordionPrimitive.Trigger
        className={cn(
          // `min-w-0` lets a truncating label shrink instead of pushing the
          // chevron past the edge.
          "group flex min-w-0 flex-1 items-center justify-between gap-4 py-4 text-left text-sm font-medium",
          "text-[var(--color-fg,#111318)] transition-colors",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent,#695cff)]",
          "disabled:pointer-events-none disabled:opacity-50",
          className,
        )}
        {...props}
      >
        {children}
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 24 24"
          width={18}
          height={18}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-[var(--color-fg,#111318)]/50 transition-transform duration-200 group-data-panel-open:rotate-180 motion-reduce:transition-none"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  );
}

export function AnimatedAccordionContent({
  className,
  children,
  ...props
}: AccordionPrimitive.Panel.Props) {
  return (
    <AccordionPrimitive.Panel
      className={cn(
        "h-(--accordion-panel-height) overflow-hidden text-sm text-[var(--color-fg,#111318)]/75",
        "transition-opacity duration-200 ease-out",
        "data-ending-style:opacity-0 data-starting-style:opacity-0",
        "motion-reduce:transition-none",
        className,
      )}
      {...props}
    >
      <div className="pt-0 pb-4">{children}</div>
    </AccordionPrimitive.Panel>
  );
}

export default AnimatedAccordion;
