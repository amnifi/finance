"use client";

import { KeyRound } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { type Tone, toneBar } from "@/components/brand/tone";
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
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toast";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

const STRENGTH_TEXT: Partial<Record<Tone, string>> = {
  rose: "text-destructive ",
  amber: "text-warning ",
  emerald: "text-success ",
};

/** Purely visual strength hint derived from the typed password. */
function passwordStrength(password: string) {
  if (!password) return null;
  const mixed =
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    (/\d/.test(password) || /[^A-Za-z0-9]/.test(password));
  if (password.length < 8)
    return { tone: "rose" as Tone, value: 25, label: "Too short" };
  if (password.length < 12)
    return { tone: "amber" as Tone, value: 55, label: "Fair" };
  if (mixed) return { tone: "emerald" as Tone, value: 100, label: "Strong" };
  return { tone: "amber" as Tone, value: 75, label: "Good" };
}

export function PasswordCard() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pending, startTransition] = useTransition();
  const [status, setStatus] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const tooShort = newPassword.length > 0 && newPassword.length < 8;
  const mismatch =
    confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmit =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    newPassword === confirmPassword;

  // Explains a disabled Save button instead of leaving the "At least 8
  // characters" hint as the only (and, once there's a mismatch, misleading)
  // text on screen.
  const disabledReason =
    currentPassword.length === 0
      ? "Enter your current password."
      : tooShort
        ? "New password must be at least 8 characters."
        : mismatch
          ? "New password and confirmation don’t match."
          : null;

  const strength = passwordStrength(newPassword);

  function handleSubmit() {
    setStatus(null);
    startTransition(async () => {
      const { error } = await authClient.changePassword({
        currentPassword,
        newPassword,
        revokeOtherSessions: true,
      });
      if (error) {
        setStatus({
          type: "error",
          message: error.message ?? "Couldn’t change your password.",
        });
        return;
      }
      const message = "Password changed. Other devices were signed out.";
      setStatus({ type: "success", message });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.add({ type: "success", title: message });
    });
  }

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={KeyRound} tone="indigo" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Password</CardTitle>
          <CardDescription>
            Changing your password signs you out of every other session.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit && !pending) handleSubmit();
          }}
        >
          <Field>
            <FieldLabel htmlFor="current-password">Current password</FieldLabel>
            <FieldContent>
              <Input
                id="current-password"
                name="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                disabled={pending}
              />
            </FieldContent>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="new-password">New password</FieldLabel>
              <FieldContent>
                <Input
                  id="new-password"
                  name="new-password"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  disabled={pending}
                  aria-invalid={tooShort || undefined}
                />
                {strength ? (
                  <div className="space-y-1 pt-1">
                    <Progress
                      value={strength.value}
                      aria-label="Password strength"
                      className={cn("gap-0", toneBar[strength.tone])}
                    />
                    <p
                      aria-live="polite"
                      className={cn(
                        "text-xs font-semibold",
                        STRENGTH_TEXT[strength.tone],
                      )}
                    >
                      {strength.label}
                    </p>
                  </div>
                ) : null}
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="confirm-password">
                Confirm new password
              </FieldLabel>
              <FieldContent>
                <Input
                  id="confirm-password"
                  name="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  disabled={pending}
                  aria-invalid={mismatch || undefined}
                />
                {mismatch ? (
                  <p
                    role="alert"
                    className="text-xs font-medium text-destructive "
                  >
                    Doesn’t match the new password.
                  </p>
                ) : null}
              </FieldContent>
            </Field>
          </div>

          <div className="flex flex-col-reverse gap-3 border-t border-border/60 pt-4 sm:flex-row sm:items-center sm:justify-between">
            {status ? (
              <InlineAlert tone={status.type === "error" ? "error" : "success"}>
                {status.message}
              </InlineAlert>
            ) : (
              <p className="text-xs text-pretty text-muted-foreground">
                {disabledReason ?? "At least 8 characters."}
              </p>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={!canSubmit || pending}
              loading={pending}
              className="w-full sm:w-auto"
            >
              Update password
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
