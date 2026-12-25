"use client";

import { Trash2, TriangleAlert } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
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
import { identifyForAnalytics } from "@/lib/analytics-identify";
import { authClient } from "@/lib/auth-client";

const DELETED_ITEMS = [
  "Every account, card, transaction and settlement you track",
  "Your connected mailboxes, saved mail queries and imports",
  "Your assistant chats",
  "Team access you’ve granted to other accounts",
];

export function DangerZoneCard() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function handleDelete() {
    setError(null);
    startTransition(async () => {
      const { error: deleteError } = await authClient.deleteUser({
        password,
        callbackURL: "/login",
      });
      if (deleteError) {
        setError(deleteError.message ?? "Couldn’t delete your account.");
        return;
      }
      identifyForAnalytics(null);
      window.location.href = "/login";
    });
  }

  return (
    <Card className="border-destructive/30 bg-destructive/10 ">
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={TriangleAlert} tone="rose" />
        <div className="min-w-0 space-y-1">
          <CardTitle className="text-destructive ">Danger zone</CardTitle>
          <CardDescription>
            Permanently delete your account and all of its data. This can’t be
            undone.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3 rounded-xl border border-destructive/20 bg-card/70 p-3 sm:flex-row sm:items-center sm:justify-between  dark:bg-card/40">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-semibold text-foreground">
              Delete account
            </p>
            <p className="text-xs text-pretty text-muted-foreground">
              You’ll be signed out everywhere immediately.
            </p>
          </div>
          <AlertDialog
            open={open}
            onOpenChange={(next) => {
              if (pending) return;
              setOpen(next);
              if (!next) {
                setPassword("");
                setError(null);
              }
            }}
          >
            <AlertDialogTrigger
              render={
                <Button
                  variant="destructive-solid"
                  size="sm"
                  className="w-full gap-1.5 sm:w-auto"
                />
              }
            >
              <Trash2 className="size-3.5" />
              Delete my account
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <IconTile
                  icon={TriangleAlert}
                  tone="rose"
                  variant="solid"
                  size="md"
                  className="mb-1"
                />
                <AlertDialogTitle>Delete your account?</AlertDialogTitle>
                <AlertDialogDescription>
                  This permanently deletes, and cannot be undone:
                </AlertDialogDescription>
              </AlertDialogHeader>

              <ul className="list-disc space-y-1 pl-5 text-left text-xs text-muted-foreground">
                {DELETED_ITEMS.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>

              <form
                className="contents"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!pending && password.length > 0) handleDelete();
                }}
              >
                <Field>
                  <FieldLabel htmlFor="delete-password">
                    Enter your password to confirm
                  </FieldLabel>
                  <FieldContent>
                    <Input
                      id="delete-password"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      autoFocus={
                        typeof window !== "undefined" &&
                        window.matchMedia("(pointer: fine)").matches
                      }
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      disabled={pending}
                    />
                  </FieldContent>
                </Field>
                {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

                <AlertDialogFooter>
                  <AlertDialogCancel disabled={pending}>
                    Cancel
                  </AlertDialogCancel>
                  <AlertDialogAction
                    type="submit"
                    variant="destructive-solid"
                    disabled={pending || password.length === 0}
                    loading={pending}
                  >
                    Delete account
                  </AlertDialogAction>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </CardContent>
    </Card>
  );
}
