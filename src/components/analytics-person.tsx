"use client";

import { useEffect } from "react";
import { identifyForAnalytics } from "@/lib/analytics-identify";

/** Keeps the analytics script's idea of who is signed in up to date. */
export function AnalyticsPerson({ id }: { id: string | null }) {
  useEffect(() => identifyForAnalytics(id), [id]);
  return null;
}
