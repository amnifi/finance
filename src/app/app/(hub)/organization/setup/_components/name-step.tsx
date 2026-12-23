"use client";

import { Sparkles } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { type SetupStep, setupStepHref } from "@/lib/family/setup-steps";
import { CreateFamilyForm } from "../../_components/create-family-form";
import { SetupFooter } from "./setup-chrome";

/** Step 1: what a family is here, and its name. */
export function NameStep({ steps }: { steps: SetupStep[] }) {
  const router = useRouter();
  const formId = useId();
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState(false);

  return (
    <>
      <Card>
        <CardHeader className="flex items-start gap-3">
          <IconTile icon={Sparkles} tone="brand" />
          <div className="min-w-0 space-y-1">
            <CardTitle>Welcome. Let’s set up your family.</CardTitle>
            <CardDescription className="text-pretty">
              Everyone in a family keeps their own Finance. You choose what to
              share: mark spending as Family, or share an account with the
              people you pick. Anything you leave as Personal stays private.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <CreateFamilyForm
            formId={formId}
            hideSubmit
            onPendingChange={setPending}
            onCreated={() => {
              setCreated(true);
              router.push(setupStepHref(2) as Route);
            }}
          />
        </CardContent>
      </Card>
      <SetupFooter
        step={1}
        steps={steps}
        skipLabel={null}
        primary={
          <Button
            type="submit"
            form={formId}
            variant="accent"
            className="h-11 sm:h-9"
            loading={pending || created}
          >
            Create family
          </Button>
        }
      />
    </>
  );
}
