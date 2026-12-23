"use client";

import { MailPlus } from "lucide-react";
import { RelativeTime } from "@/components/data/relative-time";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { FamilyRole } from "@/lib/family/limits";
import { cancelInvitationAction } from "../actions";
import { roleLabel } from "./role-pill";

export type SentInvitation = {
  id: string;
  email: string;
  role: FamilyRole;
  inviterName: string;
  expiresAt: Date;
};

export function PendingInvitations({
  invitations,
}: {
  invitations: SentInvitation[];
}) {
  return (
    <ul className="divide-y divide-border/60">
      {invitations.map((invite) => (
        <li
          key={invite.id}
          className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
        >
          <MailPlus className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">
              {invite.email}
            </p>
            <p className="text-xs text-muted-foreground">
              {roleLabel(invite.role)} · invited by {invite.inviterName} ·
              expires <RelativeTime date={invite.expiresAt} />
            </p>
          </div>
          <ConfirmDialog
            trigger={
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0 pointer-coarse:min-h-11"
              >
                Cancel
              </Button>
            }
            title={`Cancel the invitation to ${invite.email}?`}
            description="The invitation stops working. You can invite them again later."
            confirmLabel="Cancel invitation"
            cancelLabel="Keep it"
            tone="destructive"
            successMessage="Invitation canceled."
            action={() => cancelInvitationAction(invite.id)}
          />
        </li>
      ))}
    </ul>
  );
}
