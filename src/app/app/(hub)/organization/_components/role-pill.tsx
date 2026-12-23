import { Crown, ShieldCheck, UserRound } from "lucide-react";
import { StatusPill } from "@/components/brand/primitives";
import type { FamilyRole } from "@/lib/family/limits";

const ROLE = {
  owner: { label: "Owner", tone: "amber", icon: Crown },
  admin: { label: "Admin", tone: "violet", icon: ShieldCheck },
  member: { label: "Member", tone: "slate", icon: UserRound },
} as const;

export function roleLabel(role: FamilyRole) {
  return ROLE[role].label;
}

export function FamilyRolePill({ role }: { role: FamilyRole }) {
  const { label, tone, icon } = ROLE[role];
  return (
    <StatusPill tone={tone} icon={icon}>
      {label}
    </StatusPill>
  );
}
