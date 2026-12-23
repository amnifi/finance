"use client";

import { LogOut, VenetianMask } from "lucide-react";
import { useTransition } from "react";
import { stopImpersonatingAction } from "@/app/app/(hub)/admin/actions";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * Shown on every page while an admin is signed in as someone else. Without
 * it the only cue is the name in the user menu, which is exactly the kind of
 * thing that gets missed right before a destructive action.
 */
export function ImpersonationBanner({ name }: { name: string }) {
  const [pending, startTransition] = useTransition();

  function stop() {
    startTransition(async () => {
      // Resolves only on failure: the action redirects on success.
      const result = await stopImpersonatingAction();
      if (result && !result.ok) {
        toast.add({ type: "error", title: result.error });
      }
    });
  }

  return (
    <div
      aria-live="polite"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-warning/30 bg-warning/12 px-4 py-2 text-warning sm:px-6 "
    >
      <VenetianMask className="size-4 shrink-0" />
      <p className="min-w-0 flex-1 text-xs font-semibold">
        Signed in as <span className="font-bold">{name}</span> — every action is
        recorded against your admin account.
      </p>
      <Button
        variant="outline"
        size="sm"
        className="gap-1.5 border-warning/40 bg-card text-xs"
        disabled={pending}
        onClick={stop}
      >
        <LogOut />
        {pending ? "Stopping…" : "Stop impersonating"}
      </Button>
    </div>
  );
}
