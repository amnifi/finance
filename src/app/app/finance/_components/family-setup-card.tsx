"use client";

import { Users } from "lucide-react";
import type { Route } from "next";
import { useState, useTransition } from "react";
import { dismissFamilySetupAction } from "@/app/app/(hub)/organization/actions";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { Callout } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { SETUP_PATH } from "@/lib/family/setup-steps";
import { cn } from "@/lib/utils";

/** Offered once to someone allowed to create a family who has none. "Not now"
 * hides it for them for good; the Family page keeps its own card, and the
 * setup flow stays open either way. */
export function FamilySetupCard() {
  const [hidden, setHidden] = useState(false);
  const [pending, startTransition] = useTransition();
  if (hidden) return null;

  return (
    <Callout
      icon={Users}
      tone="info"
      title="Set up your family"
      description="Keep your own Finance and choose what to share with the people you add. It takes a couple of minutes."
      actions={
        <>
          <PendingLink
            href={SETUP_PATH as Route}
            className={cn(buttonVariants({ variant: "accent" }), "h-11 sm:h-9")}
          >
            Set up your family
          </PendingLink>
          <Button
            type="button"
            variant="ghost"
            className="h-11 sm:h-9"
            loading={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await dismissFamilySetupAction();
                if (!result.ok) {
                  toast.add({ type: "error", title: result.error });
                  return;
                }
                setHidden(true);
              })
            }
          >
            Not now
          </Button>
        </>
      }
    />
  );
}
