"use client";

import { useId, useState, useTransition } from "react";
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
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";

type ConfirmActionResult = { ok: true } | { ok: false; error: string };

/**
 * `AlertDialog` wrapper for destructive/confirm flows — owns its own
 * `useTransition`, shows a loading `Button`, toasts the result, and shows an
 * `InlineAlert` on failure inside the dialog. Replaces the ~6 hand-rolled
 * two-step inline confirms across the app.
 */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "default",
  confirmText,
  successMessage,
  action,
}: {
  /** The element that opens the dialog — becomes the `AlertDialogTrigger`'s `render`. */
  trigger: React.ReactElement;
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "destructive";
  /** Typed-confirm mode: the confirm button stays disabled until the user
   * types this exact string into an input. Use for irreversible actions. */
  confirmText?: string;
  /** Toast title shown on success. */
  successMessage?: string;
  action: () => Promise<ConfirmActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const inputId = useId();

  const locked = confirmText != null && typed !== confirmText;

  function handleOpenChange(next: boolean) {
    if (pending) return;
    setOpen(next);
    if (!next) {
      setError(null);
      setTyped("");
    }
  }

  function handleConfirm() {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setTyped("");
      if (successMessage) {
        toast.add({ type: "success", title: successMessage });
      }
    });
  }

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogTrigger render={trigger} />
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description ? (
            <AlertDialogDescription>{description}</AlertDialogDescription>
          ) : null}
        </AlertDialogHeader>

        {confirmText ? (
          <div className="space-y-1.5 text-left">
            <Label htmlFor={inputId} className="text-xs text-muted-foreground">
              Type{" "}
              <span className="font-mono font-semibold text-foreground">
                {confirmText}
              </span>{" "}
              to confirm
            </Label>
            <Input
              id={inputId}
              name="confirm-text"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
        ) : null}

        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {cancelLabel}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={tone === "destructive" ? "destructive" : "default"}
            disabled={pending || locked}
            loading={pending}
            onClick={handleConfirm}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
