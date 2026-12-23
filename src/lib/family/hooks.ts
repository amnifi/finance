import { APIError } from "better-auth/api";
import { count, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { member } from "@/lib/db/schema/auth";
import { FAMILY_MEMBER_LIMIT } from "./limits";

/**
 * Better Auth organization hooks. The family service in `service.ts` does the
 * real checks, inside a transaction that locks the family; these are the
 * second line of defence for anything that reaches the plugin directly (the
 * system call that creates a family, and any future server-side use of its
 * API). Over HTTP the plugin's routes are refused outright.
 */

async function refuseIfInFamily(userId: string) {
  const [existing] = await db
    .select({ id: member.id })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  if (existing) {
    throw APIError.from("FORBIDDEN", {
      code: "ALREADY_IN_FAMILY",
      message: "This person already belongs to a family.",
    });
  }
}

async function refuseIfFull(familyId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(member)
    .where(eq(member.organizationId, familyId));
  if ((row?.total ?? 0) >= FAMILY_MEMBER_LIMIT) {
    throw APIError.from("FORBIDDEN", {
      code: "FAMILY_FULL",
      message: `A family holds at most ${FAMILY_MEMBER_LIMIT} people.`,
    });
  }
}

export const familyHooks = {
  beforeCreateOrganization: async ({ user }: { user: { id: string } }) => {
    await refuseIfInFamily(user.id);
  },
  beforeAddMember: async ({
    member: added,
  }: {
    member: { userId: string; organizationId: string };
  }) => {
    await refuseIfInFamily(added.userId);
    await refuseIfFull(added.organizationId);
  },
  beforeAcceptInvitation: async ({
    invitation,
    user,
  }: {
    invitation: { organizationId: string };
    user: { id: string };
  }) => {
    await refuseIfInFamily(user.id);
    await refuseIfFull(invitation.organizationId);
  },
  // A family's slug is generated once and only ever used for routing, so no
  // update may carry one.
  beforeUpdateOrganization: async ({
    organization,
  }: {
    organization: { slug?: string };
  }) => {
    if ("slug" in organization) {
      throw APIError.from("BAD_REQUEST", {
        code: "SLUG_IMMUTABLE",
        message: "A family's slug can't be changed.",
      });
    }
  },
};
