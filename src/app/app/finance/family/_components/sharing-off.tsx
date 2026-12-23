"use client";

import { LoaderCircle, Users } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState, useTransition } from "react";
import { setFamilySharingAction } from "@/app/app/(hub)/organization/actions";
import { EmptyState } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

/**
 * Shown in place of the Family book while sharing is off. Nothing is lost:
 * the explanation says so, and the family's owner gets the button that
 * turns it back on.
 */
export function SharingOffState({
  message,
  canTurnOn,
}: {
  message: string;
  canTurnOn: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function turnOn() {
    setError(null);
    startTransition(async () => {
      const result = await setFamilySharingAction(true);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: "Family sharing is on" });
    });
  }

  return (
    <EmptyState
      icon={Users}
      title="Family sharing is turned off"
      description={`${message} Nothing is shared while it's off. Marks and sharing choices are kept, so turning it back on restores them.`}
      action={
        <div className="flex flex-col items-center gap-2">
          <div className="flex flex-wrap justify-center gap-2">
            {canTurnOn ? (
              <Button
                size="sm"
                disabled={pending}
                onClick={turnOn}
                className="min-h-11 gap-1.5 sm:min-h-8"
              >
                {pending ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : null}
                Turn Family sharing on
              </Button>
            ) : null}
            <Link
              href={"/app/finance" as Route}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              Back to My Finance
            </Link>
          </div>
          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      }
    />
  );
}
