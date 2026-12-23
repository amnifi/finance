"use client";

/**
 * From Motiq (https://motiq.dev), installed as editable source.
 * MIT License, Copyright (c) Mahammad Rustamov.
 * https://github.com/RMahammad/motiq/blob/main/LICENSE
 *
 * Ported from Radix Tabs to Base UI Tabs, the primitive layer the rest of
 * this app is built on. Base UI unmounts an inactive panel, so a panel
 * animates in on activation rather than cross-fading with the outgoing one.
 */

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { motion, type Transition, useReducedMotion } from "motion/react";
import * as React from "react";

import { cn } from "@/lib/utils";

type TransitionKind = "spring" | "tween";

const SPRING: Transition = {
  type: "spring",
  stiffness: 520,
  damping: 42,
  mass: 1,
};
const TWEEN: Transition = { duration: 0.2, ease: "easeOut" };

interface TabsAnimationContextValue {
  /** Stable id so every List gets its own sliding indicator layout group. */
  layoutId: string;
  transition: TransitionKind;
  directionAware: boolean;
  value: TabsPrimitive.Tab.Value | undefined;
  /** Whether the value has changed since mount; the first panel never animates in. */
  changed: boolean;
  reduce: boolean;
}

const TabsAnimationContext =
  React.createContext<TabsAnimationContextValue | null>(null);

function useTabsAnimation() {
  const ctx = React.useContext(TabsAnimationContext);
  if (!ctx) {
    throw new Error("AnimatedTabs.* must be rendered inside <AnimatedTabs>.");
  }
  return ctx;
}

export interface AnimatedTabsProps extends TabsPrimitive.Root.Props {
  /** Slide content in the direction of travel between tabs. */
  directionAware?: boolean;
  /** Motion feel for the active indicator + content. */
  transition?: TransitionKind;
}

/**
 * AnimatedTabs — Base UI Tabs with a Motion `layoutId` sliding active
 * indicator and content that eases in on activation.
 *
 * Accessibility: Base UI owns roles (`tablist`/`tab`/`tabpanel`), arrow-key
 * roving focus, and controlled/uncontrolled value — untouched here. The
 * indicator is purely decorative. Under `prefers-reduced-motion` the
 * indicator and content swap instantly.
 */
export function AnimatedTabs({
  directionAware = false,
  transition = "spring",
  value: valueProp,
  defaultValue,
  onValueChange,
  className,
  children,
  ...props
}: AnimatedTabsProps) {
  const reduce = useReducedMotion();
  const reactId = React.useId();
  // Controlled when `value` is passed; otherwise the tabs keep their own.
  const [innerValue, setInnerValue] = React.useState(defaultValue);
  const value = valueProp !== undefined ? valueProp : innerValue;
  const [changed, setChanged] = React.useState(false);

  const handleValueChange = React.useCallback<
    NonNullable<TabsPrimitive.Root.Props["onValueChange"]>
  >(
    (next, details) => {
      setChanged(true);
      if (valueProp === undefined) setInnerValue(next);
      onValueChange?.(next, details);
    },
    [valueProp, onValueChange],
  );

  const ctx = React.useMemo<TabsAnimationContextValue>(
    () => ({
      layoutId: `animated-tabs-indicator-${reactId}`,
      transition,
      directionAware,
      value,
      changed,
      reduce: !!reduce,
    }),
    [reactId, transition, directionAware, value, changed, reduce],
  );

  return (
    <TabsAnimationContext.Provider value={ctx}>
      <TabsPrimitive.Root
        value={value}
        onValueChange={handleValueChange}
        className={cn("flex w-full min-w-0 flex-col", className)}
        {...props}
      >
        {children}
      </TabsPrimitive.Root>
    </TabsAnimationContext.Provider>
  );
}

export function AnimatedTabsList({
  className,
  ...props
}: TabsPrimitive.List.Props) {
  return (
    <TabsPrimitive.List
      className={cn(
        "inline-flex w-fit max-w-full items-center gap-1 overflow-x-auto rounded-xl border border-[var(--color-border,#e4e7ec)]",
        "bg-[var(--color-surface,#fff)] p-1",
        className,
      )}
      {...props}
    />
  );
}

export function AnimatedTabsTrigger({
  className,
  children,
  value,
  ...props
}: TabsPrimitive.Tab.Props) {
  const { layoutId, transition, value: active, reduce } = useTabsAnimation();
  const isActive = active === value;
  const spring = transition === "spring" ? SPRING : TWEEN;

  return (
    <TabsPrimitive.Tab
      value={value}
      className={cn(
        "relative z-0 shrink-0 rounded-lg px-3.5 py-1.5 text-sm font-medium transition-colors",
        "text-[var(--color-fg,#111318)]/60 data-active:text-[var(--color-fg,#111318)]",
        // Outline-based focus + a forced-colors active boundary, since the
        // tinted pill is dropped in high-contrast and all tabs would read
        // identically.
        "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:[outline-style:solid] focus-visible:[outline-color:var(--color-accent,#695cff)]",
        "data-active:forced-colors:[outline-style:solid] data-active:forced-colors:outline-2 data-active:forced-colors:[outline-offset:-2px] data-active:forced-colors:[outline-color:Highlight]",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    >
      {isActive ? (
        <motion.span
          aria-hidden="true"
          layoutId={reduce ? undefined : layoutId}
          className="absolute inset-0 -z-10 rounded-lg bg-[var(--color-accent,#695cff)]/12"
          transition={spring}
        />
      ) : null}
      <span className="relative inline-flex items-center gap-1.5">
        {children}
      </span>
    </TabsPrimitive.Tab>
  );
}

export function AnimatedTabsContent({
  className,
  children,
  value,
  ...props
}: TabsPrimitive.Panel.Props) {
  const { transition, directionAware, changed, reduce } = useTabsAnimation();
  const spring = transition === "spring" ? SPRING : TWEEN;
  const offset = directionAware ? 24 : 8;

  return (
    <TabsPrimitive.Panel
      value={value}
      className={cn(
        "mt-3 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent,#695cff)]",
        className,
      )}
      {...props}
    >
      <motion.div
        initial={reduce || !changed ? false : { opacity: 0, x: offset }}
        animate={{ opacity: 1, x: 0 }}
        transition={reduce ? { duration: 0 } : spring}
      >
        {children}
      </motion.div>
    </TabsPrimitive.Panel>
  );
}

export default AnimatedTabs;
