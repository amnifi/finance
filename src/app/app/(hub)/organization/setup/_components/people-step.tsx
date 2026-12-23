"use client";

import { Mail, UserPlus, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { FAMILY_MEMBER_LIMIT } from "@/lib/family/limits";
import { AddMemberForm } from "../../_components/add-member-form";
import { FamilyRolePill } from "../../_components/role-pill";

export type SetupPerson = {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "member";
  /** True for the person doing the setup. */
  you: boolean;
};

export type SetupInvite = { id: string; email: string };

/** Step 2: who is in so far, and the two ways to add someone. */
export function PeopleStep({
  people,
  invites,
}: {
  people: SetupPerson[];
  invites: SetupInvite[];
}) {
  const router = useRouter();
  const full = people.length >= FAMILY_MEMBER_LIMIT;

  return (
    <>
      <Card>
        <CardHeader className="flex items-start gap-3">
          <IconTile icon={Users} tone="brand" />
          <div className="min-w-0 space-y-1">
            <CardTitle>Who’s in your family</CardTitle>
            <CardDescription className="tabular-nums">
              {people.length} of {FAMILY_MEMBER_LIMIT} people
              {invites.length > 0
                ? ` · ${invites.length} invitation${invites.length === 1 ? "" : "s"} waiting`
                : ""}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border rounded-xl border border-border">
            {people.map((person) => (
              <li
                key={person.id}
                className="flex min-h-14 items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    {person.name}
                    {person.you ? " (you)" : ""}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {person.email}
                  </p>
                </div>
                <FamilyRolePill role={person.role} />
              </li>
            ))}
            {invites.map((invite) => (
              <li
                key={invite.id}
                className="flex min-h-14 items-center justify-between gap-3 px-3 py-2"
              >
                <p className="min-w-0 truncate text-sm text-foreground">
                  {invite.email}
                </p>
                <StatusPill tone="amber" icon={Mail}>
                  Invited
                </StatusPill>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex items-start gap-3">
          <IconTile icon={UserPlus} tone="brand" />
          <div className="min-w-0 space-y-1">
            <CardTitle>Add someone</CardTitle>
            <CardDescription className="text-pretty">
              Create a login and we email them a link to set their own password,
              or invite an account that already exists. You can add more people
              any time from the Family page.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {full ? (
            <p className="text-sm text-muted-foreground">
              This family is full. Remove someone to add another person.
            </p>
          ) : (
            <AddMemberForm canAddAdmins onAdded={() => router.refresh()} />
          )}
        </CardContent>
      </Card>
    </>
  );
}
