"use client";

import { PanelsTopLeft } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Dashboard, DashboardChange } from "@/lib/finance/dashboard";
import { previewDashboardChange } from "../assistant-actions";

const FinanceDashboard = dynamic(() => import("./finance-dashboard"), {
  ssr: false,
  loading: () => <p role="status">Opening dashboard…</p>,
});

export function DashboardLauncher(layout: Dashboard) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const [error, setError] = useState("");
  function preview(change: DashboardChange) {
    start(async () => {
      setError("");
      try {
        const result = await previewDashboardChange(null, change, null);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        router.push(`/app/finance/assistant/${result.data.chatId}`);
      } catch {
        setError("Couldn’t open the review. Please try again.");
      }
    });
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium hover:bg-muted"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PanelsTopLeft className="size-4" />
        {open ? "Close dashboard" : "Explore dashboard"}
      </button>
      {open ? (
        <div className="mt-2 max-w-2xl rounded-xl border bg-card p-3 md:p-5">
          <p className="mb-1 text-xs text-muted-foreground">
            Your own ledger · Review changes in Assistant before approving.
          </p>
          <FinanceDashboard
            key={layout.month}
            layout={layout}
            active
            revision={0}
            preview={busy ? undefined : preview}
          />
          {error ? <p role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
