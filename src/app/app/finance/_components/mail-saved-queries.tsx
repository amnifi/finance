"use client";

import { BookmarkPlus } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import type { AiMailCondition } from "@/lib/finance/mail-query";
import { saveMailQuery } from "../mail/actions";

export type SavedQueryOption = {
  id: string;
  name: string;
  conditions: AiMailCondition;
  gmailQuery: string;
  autoImport: boolean;
  autoConfirm: boolean;
};

/**
 * Names a query on save: a new one ("Save as"), or a new name for the one
 * open ("Rename"), which also stores its current conditions.
 */
export function SaveQueryDialog({
  open,
  onOpenChange,
  mode,
  initialName,
  savedId,
  conditions,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "rename";
  initialName: string;
  savedId: string | null;
  conditions: AiMailCondition;
  onSaved: (id: string) => void;
}) {
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await saveMailQuery({
        id: mode === "rename" ? savedId : null,
        name,
        conditions,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved(result.data.id);
      onOpenChange(false);
      toast.add({
        type: "success",
        title: mode === "rename" ? "Query renamed" : "Query saved",
      });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent className="rounded-2xl shadow-lift sm:max-w-md">
        <form onSubmit={submit} className="grid gap-5">
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={BookmarkPlus} tone="amber" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle className="text-lg font-semibold text-balance">
                {mode === "rename" ? "Rename query" : "Save query"}
              </DialogTitle>
              <DialogDescription>
                Saved queries work with any of your mailboxes.
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="space-y-2">
            <Label htmlFor="mail-query-name" className="text-xs font-semibold">
              Name
            </Label>
            <Input
              id="mail-query-name"
              name="name"
              autoComplete="off"
              maxLength={60}
              placeholder="HDFC debit alerts…"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
          <DialogFooter>
            <Button
              type="submit"
              loading={pending}
              disabled={!name.trim()}
              className="w-full sm:w-auto"
            >
              {mode === "rename" ? "Rename query" : "Save query"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
