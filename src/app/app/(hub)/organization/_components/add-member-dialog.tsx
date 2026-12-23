"use client";

import { UserPlus } from "lucide-react";
import { useState } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AddMemberForm } from "./add-member-form";

/** Two ways in: make a login for someone who has no account, or invite
 * someone who already has one. Admins can only add ordinary members. */
export function AddMemberDialog({
  canAddAdmins,
  full,
}: {
  canAddAdmins: boolean;
  full: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
      }}
    >
      <DialogTrigger
        render={<Button size="sm" variant="accent" disabled={full} />}
      >
        <UserPlus className="size-4" />
        <span>Add member</span>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <div className="grid gap-5">
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={UserPlus} tone="brand" size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle>Add a member</DialogTitle>
              <DialogDescription>
                Each person keeps their own Finance. Joining a family doesn’t
                share anything by itself.
              </DialogDescription>
            </DialogHeader>
          </div>

          <AddMemberForm
            canAddAdmins={canAddAdmins}
            onPendingChange={setBusy}
            onAdded={() => setOpen(false)}
            footer={({ pending, submitLabel, submitIcon }) => (
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => setOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={pending}>
                  {submitIcon}
                  {submitLabel}
                </Button>
              </DialogFooter>
            )}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
