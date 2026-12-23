"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { createFamilyAction } from "../actions";

/**
 * The family name field and `createFamilyAction`, shared by the quick form on
 * the Family page and step 1 of the setup flow. It renders its own submit
 * button unless `hideSubmit` is set; the flow's sticky footer then submits it
 * through `formId` and follows `onPendingChange`.
 */
export function CreateFamilyForm({
  formId,
  hideSubmit = false,
  onCreated,
  onPendingChange,
}: {
  formId?: string;
  hideSubmit?: boolean;
  onCreated?: (familyId: string) => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const nameId = useId();

  function submit() {
    setError(null);
    onPendingChange?.(true);
    startTransition(async () => {
      const result = await createFamilyAction(name);
      onPendingChange?.(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setName("");
      toast.add({ type: "success", title: "Family created." });
      onCreated?.(result.data.familyId);
    });
  }

  return (
    <form
      id={formId}
      className="grid gap-4 sm:max-w-md"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-2">
        <Label htmlFor={nameId}>Family name</Label>
        <Input
          id={nameId}
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="The Smiths"
          maxLength={80}
          required
          autoComplete="off"
          className="h-11 sm:h-9"
        />
      </div>
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
      {hideSubmit ? null : (
        <Button
          type="submit"
          variant="accent"
          className="w-full sm:w-fit"
          loading={pending}
        >
          Create family
        </Button>
      )}
    </form>
  );
}
