"use client";

import { Crown, ShieldCheck, Trash2, UserRound } from "lucide-react";
import { RelativeTime } from "@/components/data/relative-time";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import type { FamilyRole } from "@/lib/family/limits";
import { initials } from "@/lib/initials";
import {
  changeMemberRoleAction,
  removeMemberAction,
  transferOwnershipAction,
} from "../actions";
import { FamilyRolePill } from "./role-pill";
import { type RowAction, RowActions } from "./row-actions";

export type MemberRow = {
  userId: string;
  name: string;
  email: string;
  role: FamilyRole;
  joinedAt: Date;
};

/** What `myRole` may do to `target`, mirroring the service: the owner
 * manages everyone else; an admin removes ordinary members only. */
function actionsFor(
  target: MemberRow,
  myRole: FamilyRole,
  familyName: string,
): RowAction[] {
  const who = target.name || target.email;
  if (target.role === "owner") return [];

  const remove: RowAction = {
    key: "remove",
    label: "Remove from family",
    icon: Trash2,
    tone: "rose",
    destructive: true,
    title: `Remove ${who}?`,
    description: `${who} leaves ${familyName}. Their own Finance stays theirs and they keep their account.`,
    confirmLabel: "Remove",
    success: `Removed ${who}.`,
    run: () => removeMemberAction(target.userId),
  };

  if (myRole === "owner") {
    const nextRole = target.role === "admin" ? "member" : "admin";
    return [
      {
        key: "role",
        label: nextRole === "admin" ? "Make admin" : "Make member",
        icon: nextRole === "admin" ? ShieldCheck : UserRound,
        tone: nextRole === "admin" ? "violet" : "slate",
        title:
          nextRole === "admin"
            ? `Make ${who} an admin?`
            : `Make ${who} a member?`,
        description:
          nextRole === "admin"
            ? `${who} will be able to add people and remove ordinary members.`
            : `${who} will no longer be able to add people or remove members.`,
        confirmLabel: nextRole === "admin" ? "Make admin" : "Make member",
        success: `${who} is now ${nextRole === "admin" ? "an admin" : "a member"}.`,
        run: () => changeMemberRoleAction(target.userId, nextRole),
      },
      {
        key: "transfer",
        label: "Transfer ownership",
        icon: Crown,
        tone: "amber",
        title: `Make ${who} the owner?`,
        description: `${who} becomes the owner of ${familyName}, and you become an admin. Only the new owner can change roles, transfer ownership or delete the family, and you can’t undo this yourself.`,
        confirmLabel: "Transfer ownership",
        success: `${who} now owns ${familyName}.`,
        run: () => transferOwnershipAction(target.userId),
      },
      remove,
    ];
  }

  if (myRole === "admin" && target.role === "member") return [remove];
  return [];
}

export function MembersList({
  members,
  myId,
  myRole,
  familyName,
}: {
  members: MemberRow[];
  myId: string;
  myRole: FamilyRole;
  familyName: string;
}) {
  return (
    <ul className="divide-y divide-border/60">
      {members.map((person) => {
        const actions =
          person.userId === myId ? [] : actionsFor(person, myRole, familyName);
        return (
          <li
            key={person.userId}
            className="flex items-center gap-3 py-3 first:pt-0 last:pb-0"
          >
            <Avatar className="size-9 shrink-0">
              <AvatarFallback className="bg-primary/10 text-xs font-bold text-primary">
                {initials(person.name, person.email)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="truncate text-sm font-semibold text-foreground">
                {person.name || person.email}
                {person.userId === myId ? (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    (you)
                  </span>
                ) : null}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {person.email}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <FamilyRolePill role={person.role} />
                <span className="text-xs text-muted-foreground tabular-nums">
                  Joined <RelativeTime date={person.joinedAt} />
                </span>
              </div>
            </div>
            <RowActions
              label={person.name || person.email}
              heading={person.email}
              actions={actions}
            />
          </li>
        );
      })}
    </ul>
  );
}
