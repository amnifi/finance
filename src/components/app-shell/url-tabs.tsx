"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Tabs } from "@/components/ui/tabs";

/**
 * Controlled `Tabs` whose active value is synced to `?tab=` in the URL via
 * `window.history.replaceState` — no server round-trip, and it integrates
 * natively with `useSearchParams` (see Next 16 docs, linking-and-navigating,
 * "window.history.replaceState"). Replaces the `key={tab} defaultValue={tab}`
 * pattern that never actually updated the URL.
 */
export function UrlTabs({
  tab,
  param = "tab",
  children,
  ...props
}: {
  tab: string;
  param?: string;
  children: React.ReactNode;
} & Omit<
  React.ComponentProps<typeof Tabs>,
  "value" | "defaultValue" | "onValueChange" | "children"
>) {
  const searchParams = useSearchParams();
  const [value, setValue] = useState(tab);
  // A link to the same page with a different `?tab=` re-renders the server
  // page with a new `tab` but keeps this component mounted: follow it.
  const [syncedTab, setSyncedTab] = useState(tab);
  if (tab !== syncedTab) {
    setSyncedTab(tab);
    setValue(tab);
  }

  function onValueChange(next: unknown) {
    if (typeof next !== "string") return;
    setValue(next);
    const params = new URLSearchParams(searchParams.toString());
    params.set(param, next);
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
  }

  return (
    <Tabs value={value} onValueChange={onValueChange} {...props}>
      {children}
    </Tabs>
  );
}
