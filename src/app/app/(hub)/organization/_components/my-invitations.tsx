"use client";

import { Check, MailPlus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { FamilyRole } from "@/lib/family/limits";
import { acceptInvitationAction, declineInvitationAction } from "../actions";
import { roleLabel } from "./role-pill";

export type MyInvitation = {
  id: string;
  familyName: string;
  inviterName: string;
  role: FamilyRole;
};

export function MyInvitations({
  invitations,
}: {
  invitations: MyInvitation[];
}) {
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function respond(invite: MyInvitation, accept: boolean) {
    setError(null);
    setBusy(invite.id);
    startTransition(async () => {
      const result = accept
        ? await acceptInvitationAction(invite.id)
        : await declineInvitationAction(invite.id);
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({
        type: "success",
        title: accept
          ? `You joined ${invite.familyName}.`
          : `Declined the invitation to ${invite.familyName}.`,
      });
    });
  }

  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={MailPlus} tone="indigo" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Invitations for you</CardTitle>
          <CardDescription>
            Joining doesn’t share your Finance with anyone.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
        <ul className="divide-y divide-border/60">
          {invitations.map((invite) => (
            <li
              key={invite.id}
              className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-foreground">
                  {invite.familyName}
                </p>
                <p className="text-xs text-muted-foreground">
                  {invite.inviterName} invited you as{" "}
                  {roleLabel(invite.role).toLowerCase()}.
                </p>
              </div>
              <div className="grid shrink-0 grid-cols-2 gap-2 sm:flex">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => respond(invite, false)}
                >
                  <X className="size-3.5" />
                  Decline
                </Button>
                <Button
                  size="sm"
                  disabled={pending}
                  loading={pending && busy === invite.id}
                  onClick={() => respond(invite, true)}
                >
                  <Check className="size-3.5" />
                  Accept
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
