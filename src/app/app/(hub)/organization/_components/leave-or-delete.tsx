"use client";

import { LogOut, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { FamilyRole } from "@/lib/family/limits";
import { deleteFamilyAction, leaveFamilyAction } from "../actions";

/** Leaving, for everyone but the owner; the owner sees why they can't, and
 * gets the one thing only they can do: delete the family. */
export function LeaveOrDelete({
  role,
  familyName,
}: {
  role: FamilyRole;
  familyName: string;
}) {
  if (role !== "owner") {
    return (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-pretty text-muted-foreground">
          Leaving takes you out of {familyName}. Your own Finance stays yours.
        </p>
        <ConfirmDialog
          trigger={
            <Button
              variant="outline"
              size="sm"
              className="w-full shrink-0 sm:w-auto"
            >
              <LogOut className="size-3.5" />
              Leave family
            </Button>
          }
          title={`Leave ${familyName}?`}
          description="You’ll need a new invitation to rejoin."
          confirmLabel="Leave family"
          tone="destructive"
          successMessage={`You left ${familyName}.`}
          action={leaveFamilyAction}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-xs text-pretty text-muted-foreground">
        You own this family, so you can’t leave it. Transfer ownership to
        another member first (from their menu above), or delete the family.
      </p>
      <div className="flex flex-col gap-3 rounded-xl border border-destructive/20 bg-destructive/5 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="text-xs font-semibold text-foreground">Delete family</p>
          <p className="text-xs text-pretty text-muted-foreground">
            Everyone is removed and the family is gone. No one’s Finance or
            account is deleted.
          </p>
        </div>
        <ConfirmDialog
          trigger={
            <Button
              variant="destructive-solid"
              size="sm"
              className="w-full shrink-0 gap-1.5 sm:w-auto"
            >
              <Trash2 className="size-3.5" />
              Delete family
            </Button>
          }
          title={`Delete ${familyName}?`}
          description="Every member is removed and the family can’t be recovered. Each person keeps their own account and Finance."
          confirmLabel="Delete family"
          tone="destructive"
          confirmText={familyName}
          successMessage="Family deleted."
          action={deleteFamilyAction}
        />
      </div>
    </div>
  );
}
