"use client";

import { Coffee, Repeat, Wallet } from "lucide-react";
import type { ComponentProps } from "react";
import { FlowFigure } from "./transactions-hero";

/** Icons by name: a server page cannot hand a component to a client one. */
const ICONS = { wallet: Wallet, repeat: Repeat, coffee: Coffee };

/** A `FlowFigure` the server-rendered insights hero can use. */
export function InsightFigure({
  icon,
  ...props
}: Omit<ComponentProps<typeof FlowFigure>, "icon"> & {
  icon: keyof typeof ICONS;
}) {
  return <FlowFigure icon={ICONS[icon]} {...props} />;
}
