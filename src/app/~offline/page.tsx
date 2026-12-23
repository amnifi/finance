import { WifiOff } from "lucide-react";
import type { Metadata } from "next";
import { EmptyState } from "@/components/brand/primitives";
import { RetryButton } from "./retry-button";

export const metadata: Metadata = {
  title: "Offline",
};

// Precached by the service worker and served for any page that was never
// visited online, so it must not depend on a session or on data.
export default function OfflinePage() {
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <EmptyState
        icon={WifiOff}
        tone="slate"
        headingLevel={1}
        title="You’re offline"
        description="This page hasn’t been saved on this device yet. Pages you’ve already opened still work. It’ll load once you’re back online."
        action={<RetryButton />}
      />
    </main>
  );
}
