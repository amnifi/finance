"use client";

import {
  ChevronDown,
  Crown,
  MailPlus,
  Share2,
  ShieldCheck,
  Trash2,
  UserRound,
  Users,
} from "lucide-react";
import { useState } from "react";
import { EmptyState } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { FamilyRole } from "@/lib/family/limits";
import { cn } from "@/lib/utils";
import {
  adminChangeRoleAction,
  adminDeleteFamilyAction,
  adminRemoveMemberAction,
  adminTransferOwnershipAction,
} from "../actions";
import { FamilySharingSwitch } from "./family-sharing-switch";
import { FamilyRolePill } from "./role-pill";
import { type RowAction, RowActions } from "./row-actions";

export type AdminFamily = {
  familyId: string;
  name: string;
  memberCount: number;
  pendingInvitations: number;
  /** The family's own "Family sharing" switch. */
  sharingEnabled: boolean;
  owner: { name: string; email: string } | null;
  members: { userId: string; name: string; email: string; role: FamilyRole }[];
};

function memberActions(
  family: AdminFamily,
  target: AdminFamily["members"][number],
): RowAction[] {
  if (target.role === "owner") return [];
  const who = target.name || target.email;
  const nextRole = target.role === "admin" ? "member" : "admin";
  return [
    {
      key: "role",
      label: nextRole === "admin" ? "Make admin" : "Make member",
      icon: nextRole === "admin" ? ShieldCheck : UserRound,
      tone: nextRole === "admin" ? "violet" : "slate",
      title: `Make ${who} ${nextRole === "admin" ? "an admin" : "a member"}?`,
      description: `Changes their role in ${family.name}.`,
      confirmLabel: nextRole === "admin" ? "Make admin" : "Make member",
      success: `${who} is now ${nextRole === "admin" ? "an admin" : "a member"}.`,
      run: () =>
        adminChangeRoleAction(family.familyId, target.userId, nextRole),
    },
    {
      key: "transfer",
      label: "Transfer ownership",
      icon: Crown,
      tone: "amber",
      title: `Make ${who} the owner?`,
      description: `${who} becomes the owner of ${family.name} and the current owner becomes an admin.`,
      confirmLabel: "Transfer ownership",
      success: `${who} now owns ${family.name}.`,
      run: () => adminTransferOwnershipAction(family.familyId, target.userId),
    },
    {
      key: "remove",
      label: "Remove from family",
      icon: Trash2,
      tone: "rose",
      destructive: true,
      title: `Remove ${who}?`,
      description: `${who} leaves ${family.name}. Their account and Finance are untouched.`,
      confirmLabel: "Remove",
      success: `Removed ${who}.`,
      run: () => adminRemoveMemberAction(family.familyId, target.userId),
    },
  ];
}

function FamilyItem({ family }: { family: AdminFamily }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="surface rounded-2xl">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex min-h-14 w-full items-center gap-3 rounded-2xl p-4 text-left focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-sm font-semibold text-foreground">
              {family.name}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {family.owner
                ? `Owner: ${family.owner.name || family.owner.email}`
                : "No owner"}
            </p>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span className="inline-flex items-center gap-1">
                <Users className="size-3.5" />
                {family.memberCount}{" "}
                {family.memberCount === 1 ? "member" : "members"}
              </span>
              <span className="inline-flex items-center gap-1">
                <MailPlus className="size-3.5" />
                {family.pendingInvitations} pending
              </span>
              <span className="inline-flex items-center gap-1">
                <Share2 className="size-3.5" />
                Sharing {family.sharingEnabled ? "on" : "off"}
              </span>
            </p>
          </div>
          <ChevronDown
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 border-t border-border/60 p-4">
          <FamilySharingSwitch
            enabled={family.sharingEnabled}
            familyId={family.familyId}
          />
          <ul className="divide-y divide-border/60">
            {family.members.map((person) => (
              <li
                key={person.userId}
                className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {person.name || person.email}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {person.email}
                  </p>
                  <FamilyRolePill role={person.role} />
                </div>
                <RowActions
                  label={person.name || person.email}
                  heading={person.email}
                  actions={memberActions(family, person)}
                />
              </li>
            ))}
          </ul>
          <ConfirmDialog
            trigger={
              <Button
                variant="destructive-solid"
                size="sm"
                className="w-full gap-1.5 sm:w-auto"
              >
                <Trash2 className="size-3.5" />
                Delete family
              </Button>
            }
            title={`Delete ${family.name}?`}
            description="Every member is removed and the family can’t be recovered. Accounts and Finance are not deleted."
            confirmLabel="Delete family"
            tone="destructive"
            confirmText={family.name}
            successMessage={`Deleted ${family.name}.`}
            action={() => adminDeleteFamilyAction(family.familyId)}
          />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

export function AllFamilies({ families }: { families: AdminFamily[] }) {
  if (families.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="No families yet"
        description="Families appear here once someone creates one."
      />
    );
  }
  return (
    <ul className="grid gap-3">
      {families.map((family) => (
        <FamilyItem key={family.familyId} family={family} />
      ))}
    </ul>
  );
}
