import { randomUUID } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setFamilyCreation } from "@/lib/admin/user-capabilities";
import { auth } from "@/lib/auth";
import { canCreateFamily } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { appAccess, userCapability } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import {
  account,
  invitation,
  member,
  organization,
  session,
  user,
} from "@/lib/db/schema/auth";
import { sendEmail } from "@/lib/email";
import { getFamilyFor } from "./access";
import { familyHooks } from "./hooks";
import { FAMILY_MEMBER_LIMIT } from "./limits";
import {
  acceptInvitation,
  adminChangeRole,
  adminDeleteFamily,
  adminRemoveMember,
  adminTransferOwnership,
  cancelInvitation,
  changeMemberRole,
  createFamily,
  declineInvitation,
  deleteFamily,
  inviteMember,
  leaveFamily,
  listAllFamilies,
  listMyInvitations,
  provisionMember,
  removeMember,
  renameFamily,
  transferOwnership,
} from "./service";

const NEUTRAL_EXISTS =
  "A login can't be created for that email. If they already use Finance, invite their existing account instead.";

vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const siteAdmin = vi.hoisted(() => ({
  current: null as { id: string } | null,
}));
vi.mock("@/lib/admin/guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/guard")>()),
  requireSiteAdmin: vi.fn(async () => siteAdmin.current),
}));

const sent = vi.mocked(sendEmail);

beforeEach(() => {
  sent.mockReset();
  siteAdmin.current = null;
});

async function seedUser(
  options: {
    verified?: boolean;
    role?: string;
    finance?: boolean;
    /** Granted by default so family fixtures can be built; off for the
     * tests about the permission itself. */
    familyCreate?: boolean;
  } = {},
) {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `Person ${id.slice(0, 4)}`,
      email: `${id}@example.com`,
      emailVerified: options.verified ?? true,
      role: options.role ?? "user",
    })
    .returning();
  // Families need the Finance app. Granted by themselves, which the
  // provisioning cap ignores; site admins hold every app and carry no rows.
  if ((options.finance ?? true) && row.role !== "admin") {
    await db
      .insert(appAccess)
      .values({ userId: id, app: "finance", grantedBy: id });
  }
  if (options.familyCreate ?? true) {
    await db
      .insert(userCapability)
      .values({ userId: id, capability: "family.create", grantedBy: id });
  }
  return row;
}

/** A family with its owner, created the way the app does it. */
async function seedFamily() {
  const owner = await seedUser();
  const created = await createFamily(owner, "The Smiths");
  if (!created.ok) throw new Error(created.error);
  return { owner, familyId: created.data.familyId };
}

async function addMember(
  familyId: string,
  role: "admin" | "member" = "member",
) {
  const person = await seedUser();
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: familyId,
    userId: person.id,
    role,
  });
  return person;
}

async function roleOf(userId: string) {
  return (await getFamilyFor(userId))?.role ?? null;
}

async function audits(action: string) {
  return (await db.select().from(auditLogs)).filter(
    (row) => row.action === action,
  );
}

describe("one family per person", () => {
  it("refuses a second family for the same person", async () => {
    const { owner } = await seedFamily();
    const again = await createFamily(owner, "Another");
    expect(again).toEqual({
      ok: false,
      error: "You already belong to a family.",
    });
    expect(await db.select().from(organization)).toHaveLength(1);
  });

  it("refuses two simultaneous creations without leaving an empty family", async () => {
    const person = await seedUser();
    const [a, b] = await Promise.all([
      createFamily(person, "A"),
      createFamily(person, "B"),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(organization)).toHaveLength(1);
    expect(await db.select().from(member)).toHaveLength(1);
  });

  it("gives every family a random slug and the creator the owner role", async () => {
    const { owner, familyId } = await seedFamily();
    const [row] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, familyId));
    expect(row.slug).toMatch(/^family-[0-9a-f-]{36}$/);
    expect(await roleOf(owner.id)).toBe("owner");
  });

  it("refuses an invitation for someone already in a family", async () => {
    const { owner } = await seedFamily();
    const other = await seedFamily();
    const result = await inviteMember(owner, other.owner.email, "member");
    expect(result).toMatchObject({ ok: false });
  });

  it("refuses accepting once the person has joined another family", async () => {
    const first = await seedFamily();
    const second = await seedFamily();
    const person = await seedUser();
    const a = await inviteMember(first.owner, person.email, "member");
    const b = await inviteMember(second.owner, person.email, "member");
    if (!a.ok || !b.ok) throw new Error("setup");
    expect((await acceptInvitation(person, a.data.invitationId)).ok).toBe(true);
    const late = await acceptInvitation(person, b.data.invitationId);
    expect(late).toEqual({
      ok: false,
      error: "You already belong to a family.",
    });
    expect(
      await db.select().from(member).where(eq(member.userId, person.id)),
    ).toHaveLength(1);
  });

  it("makes Better Auth's own add-member refuse it through the hooks", async () => {
    const first = await seedFamily();
    const second = await seedFamily();
    await expect(
      auth.api.addMember({
        body: {
          userId: second.owner.id,
          organizationId: first.familyId,
          role: "member",
        },
      }),
    ).rejects.toMatchObject({ body: { code: "ALREADY_IN_FAMILY" } });
  });

  it("never lets a hook-reachable update change a slug", async () => {
    await expect(
      familyHooks.beforeUpdateOrganization({ organization: { slug: "x" } }),
    ).rejects.toMatchObject({ body: { code: "SLUG_IMMUTABLE" } });
  });
});

describe("capacity", () => {
  it("refuses an invitation to a full family", async () => {
    const { owner, familyId } = await seedFamily();
    for (let i = 1; i < FAMILY_MEMBER_LIMIT; i++) await addMember(familyId);
    const person = await seedUser();
    const result = await inviteMember(owner, person.email, "member");
    expect(result).toEqual({
      ok: false,
      error: `A family holds at most ${FAMILY_MEMBER_LIMIT} people.`,
    });
  });

  it("lets only one of two simultaneous accepts take the last seat", async () => {
    const { owner, familyId } = await seedFamily();
    for (let i = 1; i < FAMILY_MEMBER_LIMIT - 1; i++) await addMember(familyId);
    const [a, b] = [await seedUser(), await seedUser()];
    const invites = await Promise.all(
      [a, b].map(async (person) => {
        const invited = await inviteMember(owner, person.email, "member");
        if (!invited.ok) throw new Error(invited.error);
        return invited.data.invitationId;
      }),
    );
    const results = await Promise.all([
      acceptInvitation(a, invites[0]),
      acceptInvitation(b, invites[1]),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(
      await db.select().from(member).where(eq(member.organizationId, familyId)),
    ).toHaveLength(FAMILY_MEMBER_LIMIT);
  });

  it("stops provisioning into a full family", async () => {
    const { owner, familyId } = await seedFamily();
    for (let i = 1; i < FAMILY_MEMBER_LIMIT; i++) await addMember(familyId);
    const result = await provisionMember(owner, {
      name: "New",
      email: "new@example.com",
      role: "member",
    });
    expect(result.ok).toBe(false);
    expect(
      await db.select().from(user).where(eq(user.email, "new@example.com")),
    ).toHaveLength(0);
  });
});

describe("roles", () => {
  it("stops an admin provisioning, inviting or removing admins", async () => {
    const { owner, familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const otherAdmin = await addMember(familyId, "admin");
    const ordinary = await addMember(familyId);

    expect(
      await provisionMember(admin, {
        name: "X",
        email: "x@example.com",
        role: "admin",
      }),
    ).toEqual({ ok: false, error: "You don't have permission to do that." });
    expect(
      await inviteMember(admin, (await seedUser()).email, "admin"),
    ).toMatchObject({ ok: false });
    expect(await removeMember(admin, otherAdmin.id)).toMatchObject({
      ok: false,
    });
    expect(await removeMember(admin, owner.id)).toMatchObject({ ok: false });
    expect(await roleOf(otherAdmin.id)).toBe("admin");
    expect(await roleOf(owner.id)).toBe("owner");

    expect((await removeMember(admin, ordinary.id)).ok).toBe(true);
    expect(await roleOf(ordinary.id)).toBeNull();
    expect(
      (await audits("family.access.denied")).length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("refuses everything to a plain member and to a non-member", async () => {
    const { familyId } = await seedFamily();
    const plain = await addMember(familyId);
    const outsider = await seedUser();
    for (const caller of [plain, outsider]) {
      expect(await renameFamily(caller, "New")).toMatchObject({ ok: false });
      expect(await removeMember(caller, plain.id)).toMatchObject({ ok: false });
      expect(await changeMemberRole(caller, plain.id, "admin")).toMatchObject({
        ok: false,
      });
      expect(await deleteFamily(caller)).toMatchObject({ ok: false });
    }
    expect(await db.select().from(organization)).toHaveLength(1);
  });

  it("lets only the owner change roles, and never to or from owner", async () => {
    const { owner, familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const plain = await addMember(familyId);
    expect(await changeMemberRole(admin, plain.id, "admin")).toMatchObject({
      ok: false,
    });
    expect((await changeMemberRole(owner, plain.id, "admin")).ok).toBe(true);
    expect(await roleOf(plain.id)).toBe("admin");
    expect(
      await changeMemberRole(owner, plain.id, "owner" as never),
    ).toMatchObject({ ok: false });
    expect(await changeMemberRole(owner, owner.id, "member")).toMatchObject({
      ok: false,
    });
    expect(await roleOf(owner.id)).toBe("owner");
  });

  it("keeps the owner from leaving, and lets a member go", async () => {
    const { owner, familyId } = await seedFamily();
    const plain = await addMember(familyId);
    expect(await leaveFamily(owner)).toMatchObject({ ok: false });
    expect(await roleOf(owner.id)).toBe("owner");
    expect((await leaveFamily(plain)).ok).toBe(true);
    expect(await roleOf(plain.id)).toBeNull();
  });

  it("leaves exactly one owner after a transfer", async () => {
    const { owner, familyId } = await seedFamily();
    const heir = await addMember(familyId);
    const outsider = await seedUser();
    expect(await transferOwnership(heir, heir.id)).toMatchObject({ ok: false });
    expect(await transferOwnership(owner, outsider.id)).toMatchObject({
      ok: false,
    });
    expect((await transferOwnership(owner, heir.id)).ok).toBe(true);
    const owners = await db
      .select()
      .from(member)
      .where(
        and(eq(member.organizationId, familyId), eq(member.role, "owner")),
      );
    expect(owners.map((row) => row.userId)).toEqual([heir.id]);
    expect(await roleOf(owner.id)).toBe("admin");
    // The old owner can now leave.
    expect((await leaveFamily(owner)).ok).toBe(true);
  });

  it("refuses a second owner at the database", async () => {
    const { familyId } = await seedFamily();
    const other = await seedUser();
    await expect(
      db.insert(member).values({
        id: randomUUID(),
        organizationId: familyId,
        userId: other.id,
        role: "owner",
      }),
    ).rejects.toThrow();
  });

  it("ends a membership's session pointer and lets the owner delete the family", async () => {
    const { owner, familyId } = await seedFamily();
    const plain = await addMember(familyId);
    await db.insert(session).values({
      id: randomUUID(),
      token: randomUUID(),
      userId: plain.id,
      expiresAt: new Date(Date.now() + 3600_000),
      activeOrganizationId: familyId,
    });
    expect((await removeMember(owner, plain.id)).ok).toBe(true);
    const [row] = await db
      .select()
      .from(session)
      .where(eq(session.userId, plain.id));
    expect(row.activeOrganizationId).toBeNull();

    expect((await deleteFamily(owner)).ok).toBe(true);
    expect(await db.select().from(organization)).toHaveLength(0);
    expect(await db.select().from(member)).toHaveLength(0);
  });
});

describe("invitations", () => {
  it("only lets the verified recipient see and accept one", async () => {
    const { owner, familyId } = await seedFamily();
    const invitee = await seedUser();
    const stranger = await seedUser();
    const invited = await inviteMember(owner, invitee.email, "member");
    if (!invited.ok) throw new Error(invited.error);
    const id = invited.data.invitationId;

    expect(await listMyInvitations(stranger)).toEqual([]);
    expect(await acceptInvitation(stranger, id)).toMatchObject({ ok: false });
    expect(await declineInvitation(stranger, id)).toMatchObject({ ok: false });
    expect(await roleOf(stranger.id)).toBeNull();

    const listed = await listMyInvitations(invitee);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id, familyId, role: "member" });
    expect((await acceptInvitation(invitee, id)).ok).toBe(true);
    expect(await roleOf(invitee.id)).toBe("member");
    // Single use.
    expect(await acceptInvitation(invitee, id)).toMatchObject({ ok: false });
  });

  it("refuses an invitation to an address that has not been verified", async () => {
    const { owner } = await seedFamily();
    const unverified = await seedUser({ verified: false });
    const invited = await inviteMember(owner, unverified.email, "member");
    if (!invited.ok) throw new Error(invited.error);
    expect(await listMyInvitations(unverified)).toEqual([]);
    expect(
      await acceptInvitation(unverified, invited.data.invitationId),
    ).toMatchObject({ ok: false });
    expect(await roleOf(unverified.id)).toBeNull();
  });

  it("refuses an expired, declined or cancelled invitation", async () => {
    const { owner } = await seedFamily();
    const person = await seedUser();
    const first = await inviteMember(owner, person.email, "member");
    if (!first.ok) throw new Error(first.error);
    await db
      .update(invitation)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invitation.id, first.data.invitationId));
    expect(
      await acceptInvitation(person, first.data.invitationId),
    ).toMatchObject({ ok: false });

    const second = await inviteMember(owner, person.email, "member");
    if (!second.ok) throw new Error(second.error);
    expect((await declineInvitation(person, second.data.invitationId)).ok).toBe(
      true,
    );
    expect(
      await acceptInvitation(person, second.data.invitationId),
    ).toMatchObject({ ok: false });

    const third = await inviteMember(owner, person.email, "member");
    if (!third.ok) throw new Error(third.error);
    expect((await cancelInvitation(owner, third.data.invitationId)).ok).toBe(
      true,
    );
    expect(
      await acceptInvitation(person, third.data.invitationId),
    ).toMatchObject({ ok: false });
  });

  it("matches the recipient's address regardless of case", async () => {
    const { owner } = await seedFamily();
    const person = await seedUser();
    const invited = await inviteMember(
      owner,
      person.email.toUpperCase(),
      "member",
    );
    if (!invited.ok) throw new Error(invited.error);
    expect((await acceptInvitation(person, invited.data.invitationId)).ok).toBe(
      true,
    );
  });

  it("refuses to invite an address that has no account", async () => {
    const { owner } = await seedFamily();
    expect(
      await inviteMember(owner, "nobody@example.com", "member"),
    ).toMatchObject({ ok: false });
  });
});

describe("provisioning", () => {
  function resetToken() {
    const html = sent.mock.calls.at(-1)?.[0].html ?? "";
    const match = /reset-password\/([A-Za-z0-9]+)\?/.exec(html);
    if (!match) throw new Error("no reset link in the email");
    return match[1];
  }

  it("creates a Finance-only, unverified user and emails a set-password link", async () => {
    const { owner, familyId } = await seedFamily();
    const result = await provisionMember(owner, {
      name: "Asha",
      email: "Asha@Example.com",
      role: "member",
    });
    if (!result.ok) throw new Error(result.error);
    const [created] = await db
      .select()
      .from(user)
      .where(eq(user.id, result.data.userId));
    expect(created).toMatchObject({
      email: "asha@example.com",
      role: "user",
      emailVerified: false,
    });
    const grants = await db
      .select()
      .from(appAccess)
      .where(eq(appAccess.userId, created.id));
    expect(grants.map((g) => g.app)).toEqual(["finance"]);
    expect(grants[0].grantedBy).toBe(owner.id);
    expect(
      await db.select().from(account).where(eq(account.userId, created.id)),
    ).toHaveLength(0);
    expect((await getFamilyFor(created.id))?.familyId).toBe(familyId);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(sent.mock.calls[0][0].to).toBe("asha@example.com");
    expect(resetToken()).toBeTruthy();
    expect((await audits("family.member.provisioned"))[0]).toMatchObject({
      actorId: owner.id,
      targetId: created.id,
    });
  });

  it("reports a failed set-password email, audits it, and a second add resends", async () => {
    const { owner, familyId } = await seedFamily();
    const input = {
      name: "Asha",
      email: "asha@example.com",
      role: "member" as const,
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    sent.mockRejectedValueOnce(new Error("smtp down"));
    const failed = await provisionMember(owner, input);
    quiet.mockRestore();
    expect(failed).toEqual({
      ok: false,
      error:
        "The login was created but the email could not be sent. Add the same address again to resend it.",
    });
    // The login and seat exist, so the resend path applies.
    const [created] = await db
      .select()
      .from(user)
      .where(eq(user.email, "asha@example.com"));
    expect((await getFamilyFor(created.id))?.familyId).toBe(familyId);
    expect(await audits("family.member.provision_email_failed")).toHaveLength(
      1,
    );
    expect(await audits("family.member.provisioned")).toHaveLength(0);

    const again = await provisionMember(owner, input);
    expect(again).toEqual({
      ok: true,
      data: { userId: created.id, resent: true },
    });
    expect(sent).toHaveBeenCalledTimes(2);
  });

  it("lets the person set a password, which also verifies the address", async () => {
    const { owner } = await seedFamily();
    const result = await provisionMember(owner, {
      name: "Asha",
      email: "asha@example.com",
      role: "member",
    });
    if (!result.ok) throw new Error(result.error);
    await auth.api.resetPassword({
      body: { token: resetToken(), newPassword: "correct horse battery" },
    });
    const [after] = await db
      .select()
      .from(user)
      .where(eq(user.id, result.data.userId));
    expect(after.emailVerified).toBe(true);
    const signedIn = await auth.api.signInEmail({
      body: { email: "asha@example.com", password: "correct horse battery" },
    });
    expect(signedIn.user.id).toBe(result.data.userId);
  });

  it("resends the link when asked again before the password is set", async () => {
    const { owner, familyId } = await seedFamily();
    const input = {
      name: "Asha",
      email: "asha@example.com",
      role: "member" as const,
    };
    const first = await provisionMember(owner, input);
    const second = await provisionMember(owner, input);
    if (!first.ok || !second.ok) throw new Error("setup");
    expect(second.data).toEqual({ userId: first.data.userId, resent: true });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(
      await db.select().from(member).where(eq(member.organizationId, familyId)),
    ).toHaveLength(2);
  });

  it("recovers when account creation succeeded but membership never happened", async () => {
    const { owner, familyId } = await seedFamily();
    const stranded = await seedUser({ verified: false, finance: false });
    await db
      .insert(appAccess)
      .values({ userId: stranded.id, app: "finance", grantedBy: owner.id });
    const result = await provisionMember(owner, {
      name: "Asha",
      email: stranded.email,
      role: "member",
    });
    expect(result.ok).toBe(true);
    expect((await getFamilyFor(stranded.id))?.familyId).toBe(familyId);
  });

  it("refuses an email that belongs to any other account", async () => {
    const { owner } = await seedFamily();
    const existing = await seedUser();
    const result = await provisionMember(owner, {
      name: "Someone",
      email: existing.email,
      role: "member",
    });
    expect(result).toEqual({
      ok: false,
      error: NEUTRAL_EXISTS,
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it("refuses to resend to someone another person provisioned, or who has signed in", async () => {
    const mine = await seedFamily();
    const theirs = await seedFamily();
    const input = {
      name: "Asha",
      email: "asha@example.com",
      role: "member" as const,
    };
    const made = await provisionMember(theirs.owner, input);
    if (!made.ok) throw new Error(made.error);
    expect(await provisionMember(mine.owner, input)).toMatchObject({
      ok: false,
    });

    await db.insert(account).values({
      id: randomUUID(),
      accountId: made.data.userId,
      providerId: "credential",
      userId: made.data.userId,
      password: "x",
    });
    expect(await provisionMember(theirs.owner, input)).toMatchObject({
      ok: false,
    });
  });

  it("rate-limits provisioning", async () => {
    const { owner } = await seedFamily();
    const results = [];
    for (let i = 0; i < 11; i++) {
      results.push(
        await provisionMember(owner, {
          name: "P",
          email: `p${i}@example.com`,
          role: "member",
        }),
      );
    }
    expect(results.slice(0, 10).every((r) => r.ok)).toBe(true);
    expect(results[10]).toMatchObject({ ok: false });
  });

  it("never lets a plain member or outsider provision", async () => {
    const { familyId } = await seedFamily();
    const plain = await addMember(familyId);
    const outsider = await seedUser();
    for (const caller of [plain, outsider]) {
      expect(
        await provisionMember(caller, {
          name: "X",
          email: "x@example.com",
          role: "member",
        }),
      ).toEqual({ ok: false, error: "You don't have permission to do that." });
    }
    expect(
      await db.select().from(user).where(eq(user.email, "x@example.com")),
    ).toHaveLength(0);
  });
});

describe("site administration", () => {
  it("refuses every operation to anyone who is not a site admin", async () => {
    const { owner, familyId } = await seedFamily();
    const plain = await addMember(familyId);
    siteAdmin.current = null;
    expect(await listAllFamilies()).toMatchObject({ ok: false });
    expect(await adminChangeRole(familyId, plain.id, "admin")).toMatchObject({
      ok: false,
    });
    expect(await adminRemoveMember(familyId, plain.id)).toMatchObject({
      ok: false,
    });
    expect(await adminTransferOwnership(familyId, plain.id)).toMatchObject({
      ok: false,
    });
    expect(await adminDeleteFamily(familyId)).toMatchObject({ ok: false });
    expect(await roleOf(plain.id)).toBe("member");
    expect(await roleOf(owner.id)).toBe("owner");
  });

  it("lets a site admin list and manage families", async () => {
    const { owner, familyId } = await seedFamily();
    const plain = await addMember(familyId);
    const admin = await seedUser({ role: "admin" });
    siteAdmin.current = admin;

    const listed = await listAllFamilies();
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.data).toHaveLength(1);
    expect(listed.data[0]).toMatchObject({
      familyId,
      memberCount: 2,
      owner: { userId: owner.id },
    });

    expect((await adminChangeRole(familyId, plain.id, "admin")).ok).toBe(true);
    expect(await roleOf(plain.id)).toBe("admin");
    expect(await adminRemoveMember(familyId, owner.id)).toMatchObject({
      ok: false,
    });
    expect((await adminTransferOwnership(familyId, plain.id)).ok).toBe(true);
    expect(await roleOf(plain.id)).toBe("owner");
    expect(await roleOf(owner.id)).toBe("admin");
    expect((await adminRemoveMember(familyId, owner.id)).ok).toBe(true);
    expect((await adminDeleteFamily(familyId)).ok).toBe(true);
    expect(await db.select().from(organization)).toHaveLength(0);
    expect((await audits("family.deleted"))[0]).toMatchObject({
      actorId: admin.id,
    });
  });
});

describe("who may build a family", () => {
  async function mintedBy(ownerId: string, count: number) {
    for (let i = 0; i < count; i++) {
      const made = await seedUser({ finance: false });
      await db
        .insert(appAccess)
        .values({ userId: made.id, app: "finance", grantedBy: ownerId });
    }
  }
  const input = (n: string) => ({
    name: "New",
    email: `${n}@example.com`,
    role: "member" as const,
  });

  it("needs the Finance app to create a family, provision or invite, and audits the refusal", async () => {
    const noFinance = await seedUser({ finance: false });
    expect(await createFamily(noFinance, "Mine")).toEqual({
      ok: false,
      error: "You don't have permission to do that.",
    });
    expect(await db.select().from(organization)).toHaveLength(0);

    const { owner } = await seedFamily();
    await db.delete(appAccess).where(eq(appAccess.userId, owner.id));
    expect((await provisionMember(owner, input("a"))).ok).toBe(false);
    expect(
      (await inviteMember(owner, (await seedUser()).email, "member")).ok,
    ).toBe(false);
    expect(
      await db.select().from(user).where(eq(user.email, "a@example.com")),
    ).toHaveLength(0);
    expect((await audits("app.access.denied")).map((r) => r.metadata)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "family.create" }),
        expect.objectContaining({ action: "family.member.provision" }),
        expect.objectContaining({ action: "family.invitation.create" }),
      ]),
    );
  });

  it("caps the live logins one person has provisioned, and only a site admin may exceed it", async () => {
    const { owner } = await seedFamily();
    await mintedBy(owner.id, 20);
    const refused = await provisionMember(owner, input("over"));
    expect(refused).toMatchObject({ ok: false });
    expect(!refused.ok && refused.error).toContain(
      "A site admin can create more",
    );
    expect(
      await db.select().from(user).where(eq(user.email, "over@example.com")),
    ).toHaveLength(0);

    // A deleted account stops counting.
    const [one] = await db
      .select()
      .from(appAccess)
      .where(
        and(eq(appAccess.grantedBy, owner.id), ne(appAccess.userId, owner.id)),
      )
      .limit(1);
    await db.delete(user).where(eq(user.id, one.userId));
    expect((await provisionMember(owner, input("under"))).ok).toBe(true);

    const siteOwner = await seedUser({ role: "admin" });
    const created = await createFamily(siteOwner, "Admin's");
    expect(created.ok).toBe(true);
    await mintedBy(siteOwner.id, 21);
    expect((await provisionMember(siteOwner, input("exempt"))).ok).toBe(true);
  });

  it("gives the same answer for an existing email whether or not it is in a family", async () => {
    const { owner } = await seedFamily();
    const loose = await seedUser();
    const housed = (await seedFamily()).owner;
    const a = await provisionMember(owner, {
      ...input("x"),
      email: loose.email,
    });
    const b = await provisionMember(owner, {
      ...input("x"),
      email: housed.email,
    });
    expect(a).toEqual({ ok: false, error: NEUTRAL_EXISTS });
    expect(b).toEqual(a);
  });
});

describe("invitations end with their sender's authority", () => {
  async function pendingFrom(inviterId: string, familyId: string) {
    const target = await seedUser();
    const id = randomUUID();
    await db.insert(invitation).values({
      id,
      organizationId: familyId,
      email: target.email,
      role: "member",
      status: "pending",
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId,
    });
    return { id, target };
  }
  async function statusOf(id: string) {
    const [row] = await db
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, id));
    return row?.status;
  }

  it("cancels an admin's invitations when they leave or are removed", async () => {
    const { owner, familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const sent = await pendingFrom(admin.id, familyId);
    const ownersOwn = await pendingFrom(owner.id, familyId);
    expect((await removeMember(owner, admin.id)).ok).toBe(true);
    expect(await statusOf(sent.id)).toBe("canceled");
    expect(await statusOf(ownersOwn.id)).toBe("pending");
    expect(await listMyInvitations(sent.target)).toEqual([]);
  });

  it("cancels an admin's invitations when they are demoted", async () => {
    const { owner, familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const sent = await pendingFrom(admin.id, familyId);
    expect((await changeMemberRole(owner, admin.id, "member")).ok).toBe(true);
    expect(await statusOf(sent.id)).toBe("canceled");
  });

  it("refuses and cancels an acceptance whose sender is no longer an admin", async () => {
    const { familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const sent = await pendingFrom(admin.id, familyId);
    // Bypass the service, as a stray write or an older row would.
    await db
      .update(member)
      .set({ role: "member" })
      .where(eq(member.userId, admin.id));
    expect(await acceptInvitation(sent.target, sent.id)).toEqual({
      ok: false,
      error: "This invitation is no longer available.",
    });
    expect(await statusOf(sent.id)).toBe("canceled");
    expect(await roleOf(sent.target.id)).toBeNull();
  });

  it("drops pending invitations with a deleted family", async () => {
    const { owner, familyId } = await seedFamily();
    const sent = await pendingFrom(owner.id, familyId);
    expect((await deleteFamily(owner)).ok).toBe(true);
    expect(await statusOf(sent.id)).toBeUndefined();
  });
});

describe("deleting an account", () => {
  async function removeAsAdmin(userId: string) {
    await (await auth.$context).internalAdapter.deleteUser(userId);
  }
  async function selfDelete(person: { id: string }) {
    await auth.options.user?.deleteUser?.beforeDelete?.(person as never);
  }

  it("refuses self-service deletion by an owner with people in the family", async () => {
    const { owner, familyId } = await seedFamily();
    await addMember(familyId);
    await expect(selfDelete(owner)).rejects.toMatchObject({
      body: { code: "FAMILY_OWNER_HAS_MEMBERS" },
    });
    expect(await roleOf(owner.id)).toBe("owner");
  });

  it("deletes a lone owner's family and lets a member simply leave", async () => {
    const lone = await seedFamily();
    await selfDelete(lone.owner);
    expect(await db.select().from(organization)).toHaveLength(0);

    const { owner, familyId } = await seedFamily();
    const person = await addMember(familyId);
    await selfDelete(person);
    expect(await roleOf(person.id)).toBeNull();
    expect(await roleOf(owner.id)).toBe("owner");
  });

  it("hands a removed owner's family to the longest-standing admin, else member", async () => {
    const { owner, familyId } = await seedFamily();
    const first = await addMember(familyId);
    const admin = await addMember(familyId, "admin");
    await removeAsAdmin(owner.id);
    expect(await roleOf(admin.id)).toBe("owner");
    expect(await roleOf(first.id)).toBe("member");

    const second = await seedFamily();
    const earlier = await addMember(second.familyId);
    await addMember(second.familyId);
    await removeAsAdmin(second.owner.id);
    expect(await roleOf(earlier.id)).toBe("owner");
    expect(
      (await audits("family.ownership_transferred")).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("deletes the family of a removed owner with nobody else, and drops a removed member's seat and invitations", async () => {
    const lone = await seedFamily();
    await removeAsAdmin(lone.owner.id);
    expect(await db.select().from(organization)).toHaveLength(0);

    const { familyId } = await seedFamily();
    const admin = await addMember(familyId, "admin");
    const target = await seedUser();
    await db.insert(invitation).values({
      id: randomUUID(),
      organizationId: familyId,
      email: target.email,
      role: "member",
      status: "pending",
      expiresAt: new Date(Date.now() + 86_400_000),
      inviterId: admin.id,
    });
    await removeAsAdmin(admin.id);
    expect(
      await db.select().from(member).where(eq(member.userId, admin.id)),
    ).toHaveLength(0);
    expect(await listMyInvitations(target)).toEqual([]);
  });

  it("lets a site admin repair a family that has no owner", async () => {
    const { owner, familyId } = await seedFamily();
    const heir = await addMember(familyId);
    // The state an earlier deletion left behind: members, no owner.
    await db.delete(member).where(eq(member.userId, owner.id));
    siteAdmin.current = await seedUser({ role: "admin" });
    expect((await adminTransferOwnership(familyId, heir.id)).ok).toBe(true);
    expect(await roleOf(heir.id)).toBe("owner");
    expect(await adminTransferOwnership(familyId, randomUUID())).toMatchObject({
      ok: false,
    });
  });
});

describe("the permission to create a family", () => {
  const DENIED =
    "Your site admin hasn't allowed you to create a family. You can still join one if you're invited.";

  it("is off for a new user and for one who existed before, and always on for a site admin", async () => {
    const fresh = await seedUser({ familyCreate: false });
    expect(await canCreateFamily(fresh)).toBe(false);
    expect(
      await db
        .select()
        .from(userCapability)
        .where(eq(userCapability.userId, fresh.id)),
    ).toHaveLength(0);
    const admin = await seedUser({ role: "admin", familyCreate: false });
    expect(await canCreateFamily(admin)).toBe(true);
  });

  it("refuses createFamily with an audited, plain message, and allows it once granted", async () => {
    const person = await seedUser({ familyCreate: false });
    expect(await createFamily(person, "Mine")).toEqual({
      ok: false,
      error: DENIED,
    });
    expect(await db.select().from(organization)).toHaveLength(0);
    expect(
      (await audits("family.access.denied")).map((row) => row.metadata),
    ).toEqual([expect.objectContaining({ action: "family.create" })]);

    const admin = await seedUser({ role: "admin" });
    siteAdmin.current = admin;
    expect((await setFamilyCreation(person.id, true)).ok).toBe(true);
    expect(await createFamily(person, "Mine")).toMatchObject({ ok: true });
    expect(await audits("admin.user.capability_changed")).toHaveLength(1);

    // A site admin needs no grant.
    const other = await seedUser({ role: "admin", familyCreate: false });
    expect(await createFamily(other, "Theirs")).toMatchObject({ ok: true });
  });

  it("never blocks being invited, provisioned or handed ownership", async () => {
    const { owner, familyId } = await seedFamily();
    const outsider = await seedUser({ familyCreate: false });
    const invited = await inviteMember(owner, outsider.email, "member");
    if (!invited.ok) throw new Error(invited.error);
    expect(
      (await acceptInvitation(outsider, invited.data.invitationId)).ok,
    ).toBe(true);
    const provisioned = await provisionMember(owner, {
      name: "New",
      email: "fresh@example.com",
      role: "member",
    });
    expect(provisioned.ok).toBe(true);
    const [made] = await db
      .select()
      .from(user)
      .where(eq(user.email, "fresh@example.com"));
    expect(await canCreateFamily(made)).toBe(false);

    expect((await transferOwnership(owner, outsider.id)).ok).toBe(true);
    expect(await roleOf(outsider.id)).toBe("owner");
    expect(await getFamilyFor(owner.id)).toMatchObject({ familyId });
  });

  it("lets only a site admin change it, and never on a site admin", async () => {
    const person = await seedUser({ familyCreate: false });
    const other = await seedUser({ familyCreate: false });
    siteAdmin.current = null;
    expect(await setFamilyCreation(person.id, true)).toMatchObject({
      ok: false,
    });
    expect(await canCreateFamily(person)).toBe(false);

    const admin = await seedUser({ role: "admin" });
    siteAdmin.current = admin;
    expect(await setFamilyCreation(admin.id, false)).toEqual({
      ok: false,
      error: "Admins can always create a family.",
    });
    expect(await setFamilyCreation(other.id, "yes")).toMatchObject({
      ok: false,
    });
    expect((await setFamilyCreation(person.id, true)).ok).toBe(true);
    expect(await canCreateFamily(person)).toBe(true);
    expect((await setFamilyCreation(person.id, false)).ok).toBe(true);
    expect(await canCreateFamily(person)).toBe(false);
  });

  it("keeps a family its owner already has after the permission is revoked", async () => {
    const { owner } = await seedFamily();
    await db.delete(userCapability).where(eq(userCapability.userId, owner.id));
    expect(await roleOf(owner.id)).toBe("owner");
  });
});
