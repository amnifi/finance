"use client";

import { UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AvatarUploader } from "@/app/app/(hub)/profile/_components/avatar-uploader";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";

export function ProfileDetailsCard({
  user,
}: {
  user: { name: string; email: string; image: string | null };
}) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const trimmed = name.trim();
  const isEmpty = trimmed.length === 0;
  const dirty = trimmed !== user.name && !isEmpty;

  function handleSave() {
    setStatus(null);
    startTransition(async () => {
      const { error } = await authClient.updateUser({ name: trimmed });
      if (error) {
        const message = error.message ?? "Couldn’t save your name.";
        startTransition(() => setStatus({ type: "error", message }));
        return;
      }
      startTransition(() =>
        setStatus({ type: "success", message: "Name updated." }),
      );
      toast.add({ type: "success", title: "Name updated." });
      router.refresh();
    });
  }

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={UserRound} tone="violet" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Profile</CardTitle>
          <CardDescription>
            Your name and photo, shown across Finance.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <AvatarUploader
          name={user.name}
          email={user.email}
          image={user.image}
        />

        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty && !pending) handleSave();
          }}
        >
          <Field>
            <FieldLabel htmlFor="profile-name">Full name</FieldLabel>
            <FieldContent>
              <Input
                id="profile-name"
                name="name"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={pending}
                maxLength={120}
                aria-invalid={isEmpty || undefined}
              />
              {isEmpty ? (
                <p className="text-xs text-pretty text-muted-foreground">
                  Enter a name to enable Save — it can’t be empty.
                </p>
              ) : null}
            </FieldContent>
          </Field>

          <div className="flex flex-col-reverse gap-3 border-t border-border/60 pt-4 sm:flex-row sm:items-center sm:justify-between">
            {status ? (
              <InlineAlert tone={status.type === "error" ? "error" : "success"}>
                {status.message}
              </InlineAlert>
            ) : (
              <span />
            )}
            <Button
              type="submit"
              size="sm"
              disabled={!dirty || pending}
              loading={pending}
              className="w-full sm:w-auto"
            >
              Save changes
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
