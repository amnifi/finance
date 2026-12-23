import { randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import { type ActionResult, impersonatorId } from "@/lib/actions";
import { requireSiteAdmin } from "@/lib/admin/guard";
import { isSiteAdmin } from "@/lib/admin/roles";
import {
  ACCESS_DENIED_ERROR,
  replaceUserApps,
  requireApp,
} from "@/lib/app-access";
import { recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import {
  canCreateFamily,
  FAMILY_CREATE_DENIED_ERROR,
} from "@/lib/capabilities";
import type { DbTransaction } from "@/lib/db";
import { db } from "@/lib/db";
import { appAccess, familySettings } from "@/lib/db/schema/access";
import {
  account,
  invitation,
  member,
  organization,
  user,
} from "@/lib/db/schema/auth";
import { sendEmail } from "@/lib/email";
import { consumeRateLimit } from "@/lib/rate-limit";
import { trackResetEmail } from "@/lib/reset-email";
import { setFamilySiteSettings } from "@/lib/settings/store";
import {
  auditFamilyDenied,
  type FamilyCaller,
  getFamilyFor,
  requireFamilyRole,
} from "./access";
import {
  FAMILY_MEMBER_LIMIT,
  type FamilyRole,
  isFamilyRole,
  roleAtLeast,
} from "./limits";
import {
  assertRoom,
  cancelInvitationsFrom,
  dissolve,
  FamilyDenied,
  FamilyError,
  insertMember,
  lockFamily,
  onMembershipEnded,
  refuse,
  requireRoleInTx,
  roleInTx,
} from "./membership";
import { readFamilySharingState, sharingOffMessage } from "./sharing";

/**
 * Everything that changes who is in a family. Plain server functions, not
 * server actions: the UI's actions and the MCP tools both call them with the
 * verified caller, and each one re-checks the caller's role itself, inside a
 * transaction that holds the family's lock, so a role that changed a moment
 * ago is never trusted. Writes go to our own tables directly (a Better Auth
 * call cannot join our transaction); the plugin's hooks in `hooks.ts` are the
 * second line of defence for anything that reaches it.
 */

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NAME_MAX = 80;

// ---------------------------------------------------------------------------
// plumbing
// ---------------------------------------------------------------------------

const denied = (): ActionResult<never> => ({
  ok: false,
  error: ACCESS_DENIED_ERROR,
});

const fail = (error: string): ActionResult<never> => ({ ok: false, error });

/** Building or growing families is closed while a site admin has Families
 * off. Read fresh, never from the request memo. */
async function siteFamiliesOff(): Promise<ActionResult<never> | null> {
  const state = await readFamilySharingState(null);
  return state.site ? null : fail(sharingOffMessage(state));
}

function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

const PLUGIN_REFUSALS = new Set(["ALREADY_IN_FAMILY", "FAMILY_FULL"]);

/** Runs `work`, turning a deliberate refusal into a failed result and
 * everything unexpected into a generic one (logged, never shown). */
async function attempt<T>(work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await work() } as ActionResult<T>;
  } catch (error) {
    if (error instanceof FamilyError) return fail(error.message);
    if (
      error instanceof APIError &&
      PLUGIN_REFUSALS.has(String(error.body?.code))
    ) {
      return fail(String(error.body?.message));
    }
    if (pgCode(error) === "23505") {
      return fail("That person already belongs to a family.");
    }
    console.error("[family] unexpected failure", error);
    return fail("Something went wrong. Try again.");
  }
}

/**
 * Runs `fn` for a caller holding at least `min` in their own family, inside
 * a transaction that has locked the family and re-read the caller's role.
 */
async function asRoleHolder<T>(
  caller: FamilyCaller,
  min: FamilyRole,
  action: string,
  fn: (ctx: {
    tx: DbTransaction;
    familyId: string;
    role: FamilyRole;
  }) => Promise<T>,
): Promise<ActionResult<{ familyId: string } & { value: T }>> {
  const access = await requireFamilyRole(caller, min, action);
  if (!access) return denied();
  const { familyId } = access;
  return attempt(async () => {
    try {
      const value = await db.transaction(async (tx) => {
        await lockFamily(tx, familyId);
        const role = await requireRoleInTx(tx, familyId, caller.id, min);
        return fn({ tx, familyId, role });
      });
      return { familyId, value };
    } catch (error) {
      if (error instanceof FamilyDenied) {
        await auditFamilyDenied(caller, action, {
          familyId,
          requiredRole: min,
        });
      }
      throw error;
    }
  });
}

async function audit(
  actorId: string,
  action: string,
  familyId: string | null,
  target: { type: string; id: string },
  metadata: Record<string, unknown> = {},
) {
  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId,
    userId: actorId,
    action,
    targetType: target.type,
    targetId: target.id,
    metadata: {
      familyId,
      ...metadata,
      ...(impersonatedBy ? { impersonatedBy } : {}),
    },
  });
}

/** Denial raised by a rule inside a transaction (an admin touching an admin):
 * recorded like any other refusal, then shown as a plain permission error. */
async function denyInside(
  caller: FamilyCaller,
  action: string,
  details: Record<string, unknown>,
): Promise<never> {
  await auditFamilyDenied(caller, action, details);
  throw new FamilyDenied(ACCESS_DENIED_ERROR);
}

function cleanName(value: string): string | null {
  const name = value.trim();
  return name && name.length <= NAME_MAX ? name : null;
}

/** Logins one person may provision over their lifetime (site admins: no cap). */
export const PROVISIONED_LOGIN_LIMIT = 20;

/**
 * Families exist to share Finance, so building or growing one needs the
 * Finance app. Refused (and audited by `requireApp`) otherwise.
 */
async function hasFinance(caller: FamilyCaller, action: string) {
  return requireApp(caller, "finance", action);
}

/** Live accounts `callerId` has provisioned. Provisioning is the only way a
 * non-admin ever writes `app_access.granted_by` (site admins are exempt from
 * the cap), so a Finance grant by them to another user is that record; a
 * deleted account drops out, and a resend never adds one. */
async function provisionedCount(callerId: string): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(appAccess)
    .innerJoin(user, eq(user.id, appAccess.userId))
    .where(
      and(
        eq(appAccess.grantedBy, callerId),
        eq(appAccess.app, "finance"),
        sql`${appAccess.userId} <> ${callerId}`,
      ),
    );
  return row?.total ?? 0;
}

const NAME_ERROR = `Enter a name of up to ${NAME_MAX} characters.`;

function cleanEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function appUrl(path: string): string {
  const base = (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  return `${base}${path}`;
}

// ---------------------------------------------------------------------------
// the family itself
// ---------------------------------------------------------------------------

/** Creates a family with the caller as its only member and owner. */
export async function createFamily(
  caller: FamilyCaller,
  name: string,
): Promise<ActionResult<{ familyId: string }>> {
  const clean = cleanName(name);
  if (!clean) return fail(NAME_ERROR);
  const off = await siteFamiliesOff();
  if (off) return off;
  if (!(await hasFinance(caller, "family.create"))) return denied();
  // Only a site admin decides who may start a family. Joining one, being
  // provisioned into one and receiving ownership never need this.
  if (!(await canCreateFamily(caller))) {
    await auditFamilyDenied(caller, "family.create", {
      capability: "family.create",
    });
    return fail(FAMILY_CREATE_DENIED_ERROR);
  }
  if (await getFamilyFor(caller.id)) {
    return fail("You already belong to a family.");
  }

  // Generated here and never accepted from anyone: it only routes.
  const slug = `family-${randomUUID()}`;
  const result = await attempt(async () => {
    try {
      // The system form of the plugin call: no headers, the creator named in
      // the body. The caller was verified by whoever called this.
      const created = await auth.api.createOrganization({
        body: { name: clean, slug, userId: caller.id },
      });
      return { familyId: created.id };
    } catch (error) {
      // The plugin inserts the organization, then its owner. If the owner
      // insert lost a race (the unique index on member.user_id), the
      // organization is left with nobody in it; remove exactly that one.
      await db
        .delete(organization)
        .where(
          and(
            eq(organization.slug, slug),
            sql`not exists (select 1 from ${member} where ${member.organizationId} = ${organization.id})`,
          ),
        );
      throw error;
    }
  });
  if (result.ok) {
    await audit(caller.id, "family.created", result.data.familyId, {
      type: "family",
      id: result.data.familyId,
    });
  }
  return result;
}

export async function renameFamily(
  caller: FamilyCaller,
  name: string,
): Promise<ActionResult> {
  const clean = cleanName(name);
  if (!clean) return fail(NAME_ERROR);
  const result = await asRoleHolder(
    caller,
    "admin",
    "family.rename",
    async ({ tx, familyId }) => {
      await tx
        .update(organization)
        .set({ name: clean })
        .where(eq(organization.id, familyId));
    },
  );
  if (!result.ok) return result;
  await audit(caller.id, "family.renamed", result.data.familyId, {
    type: "family",
    id: result.data.familyId,
  });
  return { ok: true };
}

export async function deleteFamily(
  caller: FamilyCaller,
): Promise<ActionResult> {
  const result = await asRoleHolder(
    caller,
    "owner",
    "family.delete",
    ({ tx, familyId }) => dissolve(tx, familyId),
  );
  if (!result.ok) return result;
  await audit(
    caller.id,
    "family.deleted",
    result.data.familyId,
    {
      type: "family",
      id: result.data.familyId,
    },
    { memberCount: result.data.value },
  );
  return { ok: true };
}

// ---------------------------------------------------------------------------
// adding people
// ---------------------------------------------------------------------------

/** Whether `existing` is a login this caller already provisioned for their
 * family that nobody has used yet, so provisioning it again means resending
 * the link rather than refusing. */
async function isUnclaimedProvision(
  existing: typeof user.$inferSelect,
  callerId: string,
  familyId: string,
): Promise<boolean> {
  if (existing.emailVerified || existing.banned || existing.role !== "user") {
    return false;
  }
  const [credential] = await db
    .select({ id: account.id })
    .from(account)
    .where(
      and(
        eq(account.userId, existing.id),
        eq(account.providerId, "credential"),
      ),
    )
    .limit(1);
  if (credential) return false;
  const [grant] = await db
    .select({ app: appAccess.app })
    .from(appAccess)
    .where(
      and(eq(appAccess.userId, existing.id), eq(appAccess.grantedBy, callerId)),
    )
    .limit(1);
  if (!grant) return false;
  const [membership] = await db
    .select({ familyId: member.organizationId })
    .from(member)
    .where(eq(member.userId, existing.id))
    .limit(1);
  return !membership || membership.familyId === familyId;
}

/**
 * Creates a login for someone who has no account and adds them to the
 * caller's family. The account is made server-side with fixed inputs (role
 * `user`, unverified, Finance only, no password), then an emailed link lets
 * the person choose a password; following it also verifies the address.
 *
 * Retryable: if account creation succeeded but membership or the email did
 * not, asking again for the same address resends the link instead of failing,
 * as long as the account is still one this caller provisioned that nobody has
 * signed in to. Any other existing account is refused (invite it instead).
 */
export async function provisionMember(
  caller: FamilyCaller,
  input: { name: string; email: string; role: "member" | "admin" },
): Promise<ActionResult<{ userId: string; resent: boolean }>> {
  const name = cleanName(input.name);
  const email = cleanEmail(input.email);
  if (!name) return fail(NAME_ERROR);
  if (!email) return fail("Enter a valid email address.");
  if (input.role !== "member" && input.role !== "admin") {
    return fail("Choose Member or Admin.");
  }

  const off = await siteFamiliesOff();
  if (off) return off;
  if (!(await hasFinance(caller, "family.member.provision"))) {
    return denied();
  }
  const access = await requireFamilyRole(
    caller,
    "admin",
    "family.member.provision",
  );
  if (!access) return denied();
  const { familyId } = access;
  if (input.role === "admin" && access.role !== "owner") {
    await auditFamilyDenied(caller, "family.member.provision", {
      familyId,
      requiredRole: "owner",
      actualRole: access.role,
      requestedRole: input.role,
    });
    return denied();
  }

  const limit = await consumeRateLimit(
    `family.provision:${caller.id}`,
    10,
    3600,
  );
  if (!limit.allowed) {
    return fail(
      `Too many logins created. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minutes.`,
    );
  }

  const result = await attempt(async () => {
    const [existing] = await db
      .select()
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    let userId: string;
    let resent = false;
    if (existing) {
      if (!(await isUnclaimedProvision(existing, caller.id, familyId))) {
        // One message whether or not they are in a family, so this form
        // can't be used to learn who is registered or where.
        refuse(
          "A login can't be created for that email. If they already use Finance, invite their existing account instead.",
        );
      }
      userId = existing.id;
      resent = true;
    } else {
      if (
        !isSiteAdmin(caller.role) &&
        (await provisionedCount(caller.id)) >= PROVISIONED_LOGIN_LIMIT
      ) {
        refuse(
          `You've created the most logins one person may (${PROVISIONED_LOGIN_LIMIT}). A site admin can create more.`,
        );
      }
      const [size] = await db
        .select({ total: count() })
        .from(member)
        .where(eq(member.organizationId, familyId));
      if ((size?.total ?? 0) >= FAMILY_MEMBER_LIMIT) {
        refuse(`A family holds at most ${FAMILY_MEMBER_LIMIT} people.`);
      }
      // System form: no headers, so no session is consulted, and every input
      // is fixed here rather than taken from the request.
      const created = await auth.api.createUser({
        body: { name, email, role: "user" },
      });
      userId = created.user.id;
      try {
        await replaceUserApps(userId, ["finance"], caller.id);
      } catch (error) {
        await db.delete(user).where(eq(user.id, userId));
        throw error;
      }
    }

    await db.transaction(async (tx) => {
      await lockFamily(tx, familyId);
      const role = await requireRoleInTx(tx, familyId, caller.id, "admin");
      if (input.role === "admin" && role !== "owner") {
        throw new FamilyDenied(ACCESS_DENIED_ERROR);
      }
      if ((await roleInTx(tx, familyId, userId)) !== null) return;
      await assertRoom(tx, familyId);
      await insertMember(tx, familyId, userId, input.role);
    });

    // better-auth reports a failed send as success, so the outcome is read
    // from the send itself.
    let emailFailed = false;
    try {
      ({ emailFailed } = await trackResetEmail(() =>
        auth.api.requestPasswordReset({
          body: { email, redirectTo: "/reset-password" },
        }),
      ));
    } catch (error) {
      console.error("[family] set-password email failed", error);
      emailFailed = true;
    }
    if (emailFailed) {
      await audit(
        caller.id,
        "family.member.provision_email_failed",
        familyId,
        { type: "user", id: userId },
        { role: input.role, resent },
      );
      refuse(
        "The login was created but the email could not be sent. Add the same address again to resend it.",
      );
    }
    return { userId, resent };
  });
  if (result.ok) {
    await audit(
      caller.id,
      "family.member.provisioned",
      familyId,
      { type: "user", id: result.data.userId },
      { role: input.role, resent: result.data.resent },
    );
  }
  return result;
}

/** Invites an existing account by email. Only that account, with that
 * address verified, can accept. */
export async function inviteMember(
  caller: FamilyCaller,
  emailInput: string,
  role: "member" | "admin",
): Promise<ActionResult<{ invitationId: string }>> {
  const email = cleanEmail(emailInput);
  if (!email) return fail("Enter a valid email address.");
  if (role !== "member" && role !== "admin") {
    return fail("Choose Member or Admin.");
  }

  const off = await siteFamiliesOff();
  if (off) return off;
  if (!(await hasFinance(caller, "family.invitation.create"))) {
    return denied();
  }
  const access = await requireFamilyRole(
    caller,
    "admin",
    "family.invitation.create",
  );
  if (!access) return denied();
  if (role === "admin" && access.role !== "owner") {
    await auditFamilyDenied(caller, "family.invitation.create", {
      familyId: access.familyId,
      requiredRole: "owner",
      actualRole: access.role,
      requestedRole: role,
    });
    return denied();
  }

  const limit = await consumeRateLimit(`family.invite:${caller.id}`, 20, 3600);
  if (!limit.allowed) {
    return fail(
      `Too many invitations. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minutes.`,
    );
  }

  const result = await asRoleHolder(
    caller,
    "admin",
    "family.invitation.create",
    async ({ tx, familyId, role: callerRole }) => {
      if (role === "admin" && callerRole !== "owner") {
        throw new FamilyDenied(ACCESS_DENIED_ERROR);
      }
      const [target] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, email))
        .limit(1);
      if (!target) {
        refuse("No account uses that email. Create a login for them instead.");
      }
      if (target.id === caller.id) refuse("You're already in this family.");
      const [theirs] = await tx
        .select({ id: member.id })
        .from(member)
        .where(eq(member.userId, target.id))
        .limit(1);
      if (theirs) refuse("That person already belongs to a family.");
      await assertRoom(tx, familyId);

      const [pending] = await tx
        .select({ id: invitation.id })
        .from(invitation)
        .where(
          and(
            eq(invitation.organizationId, familyId),
            eq(invitation.email, email),
            eq(invitation.status, "pending"),
            gt(invitation.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (pending) refuse("That person has already been invited.");

      const id = randomUUID();
      await tx.insert(invitation).values({
        id,
        organizationId: familyId,
        email,
        role,
        status: "pending",
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
        inviterId: caller.id,
      });
      const [family] = await tx
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, familyId));
      return { id, familyName: family?.name ?? "a family" };
    },
  );
  if (!result.ok) return result;

  const { familyId, value } = result.data;
  await audit(
    caller.id,
    "family.invitation.created",
    familyId,
    { type: "invitation", id: value.id },
    { role },
  );
  // Best effort: the invitation also shows on the person's family page, so a
  // mail failure must not undo it.
  try {
    await sendEmail({
      to: email,
      subject: "You've been invited to a family on Finance",
      html: `<p>You've been invited to join <strong>${escapeHtml(value.familyName)}</strong> on Finance.</p><p>Sign in and open your family page to accept or decline: <a href="${appUrl("/app/organization")}">${appUrl("/app/organization")}</a></p><p>The invitation expires in 7 days.</p>`,
    });
  } catch (error) {
    console.error("[family] invitation email failed", error);
  }
  return { ok: true, data: { invitationId: value.id } };
}

// ---------------------------------------------------------------------------
// invitations
// ---------------------------------------------------------------------------

export type InvitationSummary = {
  id: string;
  familyId: string;
  familyName: string;
  role: FamilyRole;
  inviterName: string;
  email: string;
  expiresAt: Date;
};

/** Pending, unexpired invitations addressed to the caller's own, verified
 * email. An unverified address sees none: anyone can claim an address by
 * having an operator provision it, so only a verified one proves the inbox. */
export async function listMyInvitations(
  caller: FamilyCaller,
): Promise<InvitationSummary[]> {
  const [me] = await db
    .select({ email: user.email, verified: user.emailVerified })
    .from(user)
    .where(eq(user.id, caller.id));
  if (!me?.verified) return [];
  const rows = await db
    .select({
      id: invitation.id,
      familyId: organization.id,
      familyName: organization.name,
      role: invitation.role,
      inviterName: user.name,
      email: invitation.email,
      expiresAt: invitation.expiresAt,
    })
    .from(invitation)
    .innerJoin(organization, eq(invitation.organizationId, organization.id))
    .innerJoin(user, eq(invitation.inviterId, user.id))
    .where(
      and(
        eq(sql`lower(${invitation.email})`, me.email.toLowerCase()),
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(invitation.createdAt));
  return rows.map((row) => ({
    ...row,
    role: row.role && isFamilyRole(row.role) ? row.role : "member",
  }));
}

/** The family's own pending invitations, for the people who can cancel them. */
export async function listFamilyInvitations(
  caller: FamilyCaller,
): Promise<ActionResult<InvitationSummary[]>> {
  const access = await requireFamilyRole(
    caller,
    "admin",
    "family.invitation.list",
  );
  if (!access) return denied();
  const rows = await db
    .select({
      id: invitation.id,
      familyId: organization.id,
      familyName: organization.name,
      role: invitation.role,
      inviterName: user.name,
      email: invitation.email,
      expiresAt: invitation.expiresAt,
    })
    .from(invitation)
    .innerJoin(organization, eq(invitation.organizationId, organization.id))
    .innerJoin(user, eq(invitation.inviterId, user.id))
    .where(
      and(
        eq(invitation.organizationId, access.familyId),
        eq(invitation.status, "pending"),
        gt(invitation.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(invitation.createdAt));
  return {
    ok: true,
    data: rows.map((row) => ({
      ...row,
      role: row.role && isFamilyRole(row.role) ? row.role : "member",
    })),
  };
}

const INVITATION_GONE = "This invitation is no longer available.";

/**
 * Loads an invitation for its recipient inside a transaction that holds the
 * family lock. Refuses (and audits) unless the caller is the account whose
 * verified email the invitation was sent to, so a guessed id is useless.
 */
async function claimInvitation(
  tx: DbTransaction,
  caller: FamilyCaller,
  invitationId: string,
  familyId: string,
  action: string,
) {
  const [row] = await tx
    .select()
    .from(invitation)
    .where(eq(invitation.id, invitationId))
    .for("update");
  const [me] = await tx
    .select({ email: user.email, verified: user.emailVerified })
    .from(user)
    .where(eq(user.id, caller.id));
  if (
    !row ||
    row.organizationId !== familyId ||
    !me?.verified ||
    row.email.toLowerCase() !== me.email.toLowerCase()
  ) {
    return denyInside(caller, action, { familyId, invitationId });
  }
  if (row.status !== "pending" || row.expiresAt <= new Date()) {
    refuse(INVITATION_GONE);
  }
  return row;
}

async function invitationFamily(invitationId: string): Promise<string> {
  const [row] = await db
    .select({ familyId: invitation.organizationId })
    .from(invitation)
    .where(eq(invitation.id, invitationId));
  if (!row) refuse(INVITATION_GONE);
  return row.familyId;
}

export async function acceptInvitation(
  caller: FamilyCaller,
  invitationId: string,
): Promise<ActionResult<{ familyId: string }>> {
  const action = "family.invitation.accept";
  const off = await siteFamiliesOff();
  if (off) return off;
  const result = await attempt(async () => {
    const familyId = await invitationFamily(invitationId);
    let stale = false;
    await db.transaction(async (tx) => {
      await lockFamily(tx, familyId);
      const row = await claimInvitation(
        tx,
        caller,
        invitationId,
        familyId,
        action,
      );
      // The invitation carries its sender's authority, so it is only as good
      // as that authority now (an admin invites members; only the owner
      // invites admins). If it lapsed, cancel it rather than let it join.
      const sender = await roleInTx(tx, familyId, row.inviterId);
      if (
        !sender ||
        !roleAtLeast(sender, row.role === "admin" ? "owner" : "admin")
      ) {
        await tx
          .update(invitation)
          .set({ status: "canceled" })
          .where(eq(invitation.id, invitationId));
        stale = true;
        return;
      }
      const [already] = await tx
        .select({ id: member.id })
        .from(member)
        .where(eq(member.userId, caller.id))
        .limit(1);
      if (already) refuse("You already belong to a family.");
      await assertRoom(tx, familyId);
      const role = row.role && isFamilyRole(row.role) ? row.role : "member";
      await insertMember(
        tx,
        familyId,
        caller.id,
        role === "owner" ? "member" : role,
      );
      await tx
        .update(invitation)
        .set({ status: "accepted" })
        .where(eq(invitation.id, invitationId));
    });
    // Outside the transaction so the cancellation above is kept.
    if (stale) refuse(INVITATION_GONE);
    return { familyId };
  });
  if (result.ok) {
    await audit(caller.id, "family.invitation.accepted", result.data.familyId, {
      type: "invitation",
      id: invitationId,
    });
  }
  return result;
}

export async function declineInvitation(
  caller: FamilyCaller,
  invitationId: string,
): Promise<ActionResult> {
  const result = await attempt(async () => {
    const familyId = await invitationFamily(invitationId);
    await db.transaction(async (tx) => {
      await lockFamily(tx, familyId);
      await claimInvitation(
        tx,
        caller,
        invitationId,
        familyId,
        "family.invitation.decline",
      );
      await tx
        .update(invitation)
        .set({ status: "rejected" })
        .where(eq(invitation.id, invitationId));
    });
    return { familyId };
  });
  if (!result.ok) return result;
  await audit(caller.id, "family.invitation.declined", result.data.familyId, {
    type: "invitation",
    id: invitationId,
  });
  return { ok: true };
}

export async function cancelInvitation(
  caller: FamilyCaller,
  invitationId: string,
): Promise<ActionResult> {
  const result = await asRoleHolder(
    caller,
    "admin",
    "family.invitation.cancel",
    async ({ tx, familyId }) => {
      const [row] = await tx
        .select({ status: invitation.status })
        .from(invitation)
        .where(
          and(
            eq(invitation.id, invitationId),
            eq(invitation.organizationId, familyId),
          ),
        )
        .for("update");
      if (row?.status !== "pending") refuse(INVITATION_GONE);
      await tx
        .update(invitation)
        .set({ status: "canceled" })
        .where(eq(invitation.id, invitationId));
    },
  );
  if (!result.ok) return result;
  await audit(caller.id, "family.invitation.canceled", result.data.familyId, {
    type: "invitation",
    id: invitationId,
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// roles and removal
// ---------------------------------------------------------------------------

type AssignableRole = "admin" | "member";

function isAssignable(role: string): role is AssignableRole {
  return role === "admin" || role === "member";
}

async function applyRole(
  tx: DbTransaction,
  familyId: string,
  userId: string,
  role: AssignableRole,
): Promise<FamilyRole> {
  const current = await roleInTx(tx, familyId, userId);
  if (!current) refuse("That person isn't in this family.");
  if (current === "owner") {
    refuse("The owner's role can't be changed. Transfer ownership instead.");
  }
  await tx
    .update(member)
    .set({ role })
    .where(and(eq(member.organizationId, familyId), eq(member.userId, userId)));
  // A demoted admin can no longer invite, so what they sent stops with it.
  if (current === "admin" && role === "member") {
    await cancelInvitationsFrom(tx, familyId, userId);
  }
  return current;
}

async function applyRemoval(
  tx: DbTransaction,
  familyId: string,
  userId: string,
): Promise<FamilyRole> {
  const current = await roleInTx(tx, familyId, userId);
  if (!current) refuse("That person isn't in this family.");
  if (current === "owner") {
    refuse(
      "The owner can't be removed. Transfer ownership or delete the family first.",
    );
  }
  await onMembershipEnded(tx, familyId, userId);
  await tx
    .delete(member)
    .where(and(eq(member.organizationId, familyId), eq(member.userId, userId)));
  return current;
}

async function applyTransfer(
  tx: DbTransaction,
  familyId: string,
  fromUserId: string,
  toUserId: string,
) {
  if (fromUserId === toUserId) refuse("You already own this family.");
  if ((await roleInTx(tx, familyId, toUserId)) === null) {
    refuse("That person isn't in this family.");
  }
  if ((await roleInTx(tx, familyId, fromUserId)) !== "owner") {
    refuse("Only the owner can transfer ownership.");
  }
  // The old owner steps down first so the one-owner index never sees two.
  await tx
    .update(member)
    .set({ role: "admin" })
    .where(
      and(eq(member.organizationId, familyId), eq(member.userId, fromUserId)),
    );
  await tx
    .update(member)
    .set({ role: "owner" })
    .where(
      and(eq(member.organizationId, familyId), eq(member.userId, toUserId)),
    );
}

export async function changeMemberRole(
  caller: FamilyCaller,
  userId: string,
  role: AssignableRole,
): Promise<ActionResult> {
  if (!isAssignable(role)) return fail("Choose Member or Admin.");
  const result = await asRoleHolder(
    caller,
    "owner",
    "family.member.change_role",
    ({ tx, familyId }) => applyRole(tx, familyId, userId, role),
  );
  if (!result.ok) return result;
  await audit(
    caller.id,
    "family.member.role_changed",
    result.data.familyId,
    { type: "user", id: userId },
    { from: result.data.value, to: role },
  );
  return { ok: true };
}

export async function removeMember(
  caller: FamilyCaller,
  userId: string,
): Promise<ActionResult> {
  if (userId === caller.id) {
    return fail("Use Leave family to remove yourself.");
  }
  const action = "family.member.remove";
  const result = await asRoleHolder(
    caller,
    "admin",
    action,
    async ({ tx, familyId, role }) => {
      const targetRole = await roleInTx(tx, familyId, userId);
      // An admin manages ordinary members only.
      if (targetRole && role !== "owner" && roleAtLeast(targetRole, "admin")) {
        await denyInside(caller, action, {
          familyId,
          requiredRole: "owner",
          actualRole: role,
          targetRole,
        });
      }
      return applyRemoval(tx, familyId, userId);
    },
  );
  if (!result.ok) return result;
  await audit(
    caller.id,
    "family.member.removed",
    result.data.familyId,
    { type: "user", id: userId },
    { role: result.data.value },
  );
  return { ok: true };
}

/** Members leave on their own; the owner must hand over or delete first. */
export async function leaveFamily(caller: FamilyCaller): Promise<ActionResult> {
  const result = await asRoleHolder(
    caller,
    "member",
    "family.leave",
    async ({ tx, familyId, role }) => {
      if (role === "owner") {
        refuse("Transfer ownership or delete the family before you leave.");
      }
      return applyRemoval(tx, familyId, caller.id);
    },
  );
  if (!result.ok) return result;
  await audit(caller.id, "family.member.left", result.data.familyId, {
    type: "user",
    id: caller.id,
  });
  return { ok: true };
}

export async function transferOwnership(
  caller: FamilyCaller,
  toUserId: string,
): Promise<ActionResult> {
  const result = await asRoleHolder(
    caller,
    "owner",
    "family.transfer_ownership",
    ({ tx, familyId }) => applyTransfer(tx, familyId, caller.id, toUserId),
  );
  if (!result.ok) return result;
  await audit(caller.id, "family.ownership_transferred", result.data.familyId, {
    type: "user",
    id: toUserId,
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// site administration
// ---------------------------------------------------------------------------

export type FamilySummary = {
  familyId: string;
  name: string;
  createdAt: Date;
  memberCount: number;
  pendingInvitations: number;
  /** The family's own "Family sharing" switch (not the site's). */
  sharingEnabled: boolean;
  owner: { userId: string; name: string; email: string } | null;
  members: { userId: string; name: string; email: string; role: FamilyRole }[];
};

/** Every family with its people and roles, for the site admin. Membership
 * only: nothing here reads a family's Finance. */
export async function listAllFamilies(): Promise<
  ActionResult<FamilySummary[]>
> {
  const admin = await requireSiteAdmin("family.list_all");
  if (!admin) return denied();

  const [families, people, invites, switches] = await Promise.all([
    db.select().from(organization).orderBy(organization.createdAt),
    db
      .select({
        familyId: member.organizationId,
        userId: member.userId,
        name: user.name,
        email: user.email,
        role: member.role,
      })
      .from(member)
      .innerJoin(user, eq(member.userId, user.id))
      .orderBy(member.createdAt),
    db
      .select({ familyId: invitation.organizationId, total: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date()),
        ),
      )
      .groupBy(invitation.organizationId),
    db
      .select({
        familyId: familySettings.familyId,
        on: familySettings.sharingEnabled,
      })
      .from(familySettings),
  ]);
  const pending = new Map(invites.map((row) => [row.familyId, row.total]));
  const sharing = new Map(switches.map((row) => [row.familyId, row.on]));

  return {
    ok: true,
    data: families.map((family) => {
      const members = people
        .filter((row) => row.familyId === family.id)
        .map(({ familyId: _family, role, ...rest }) => ({
          ...rest,
          role: isFamilyRole(role) ? role : ("member" as const),
        }));
      const owner = members.find((row) => row.role === "owner");
      return {
        familyId: family.id,
        name: family.name,
        createdAt: family.createdAt,
        memberCount: members.length,
        pendingInvitations: pending.get(family.id) ?? 0,
        sharingEnabled: sharing.get(family.id) ?? true,
        owner: owner
          ? { userId: owner.userId, name: owner.name, email: owner.email }
          : null,
        members,
      };
    }),
  };
}

/** Runs a site-admin change inside the family's lock and audits it. */
async function asSiteAdmin<T>(
  action: string,
  familyId: string,
  fn: (tx: DbTransaction, adminId: string) => Promise<T>,
): Promise<ActionResult<{ adminId: string; value: T }>> {
  const admin = await requireSiteAdmin(action);
  if (!admin) return denied();
  return attempt(async () => {
    const value = await db.transaction(async (tx) => {
      await lockFamily(tx, familyId);
      return fn(tx, admin.id);
    });
    return { adminId: admin.id, value };
  });
}

export async function adminChangeRole(
  familyId: string,
  userId: string,
  role: AssignableRole,
): Promise<ActionResult> {
  if (!isAssignable(role)) return fail("Choose Member or Admin.");
  const result = await asSiteAdmin("family.admin.change_role", familyId, (tx) =>
    applyRole(tx, familyId, userId, role),
  );
  if (!result.ok) return result;
  await audit(
    result.data.adminId,
    "family.member.role_changed",
    familyId,
    { type: "user", id: userId },
    { from: result.data.value, to: role, siteAdmin: true },
  );
  return { ok: true };
}

export async function adminRemoveMember(
  familyId: string,
  userId: string,
): Promise<ActionResult> {
  const result = await asSiteAdmin(
    "family.admin.remove_member",
    familyId,
    (tx) => applyRemoval(tx, familyId, userId),
  );
  if (!result.ok) return result;
  await audit(
    result.data.adminId,
    "family.member.removed",
    familyId,
    { type: "user", id: userId },
    { role: result.data.value, siteAdmin: true },
  );
  return { ok: true };
}

export async function adminTransferOwnership(
  familyId: string,
  toUserId: string,
): Promise<ActionResult> {
  const result = await asSiteAdmin(
    "family.admin.transfer_ownership",
    familyId,
    async (tx) => {
      const [owner] = await tx
        .select({ userId: member.userId })
        .from(member)
        .where(
          and(eq(member.organizationId, familyId), eq(member.role, "owner")),
        );
      if (!owner) {
        // Repair for a family left ownerless (its owner's account went
        // without a successor): promote one of the people still in it.
        if ((await roleInTx(tx, familyId, toUserId)) === null) {
          refuse("That person isn't in this family.");
        }
        await tx
          .update(member)
          .set({ role: "owner" })
          .where(
            and(
              eq(member.organizationId, familyId),
              eq(member.userId, toUserId),
            ),
          );
        return;
      }
      await applyTransfer(tx, familyId, owner.userId, toUserId);
    },
  );
  if (!result.ok) return result;
  await audit(
    result.data.adminId,
    "family.ownership_transferred",
    familyId,
    { type: "user", id: toUserId },
    { siteAdmin: true },
  );
  return { ok: true };
}

export async function adminDeleteFamily(
  familyId: string,
): Promise<ActionResult> {
  const result = await asSiteAdmin("family.admin.delete", familyId, (tx) =>
    dissolve(tx, familyId),
  );
  if (!result.ok) return result;
  await audit(
    result.data.adminId,
    "family.deleted",
    familyId,
    { type: "family", id: familyId },
    { memberCount: result.data.value, siteAdmin: true },
  );
  return { ok: true };
}

// ---------------------------------------------------------------------------
// feature switches
// ---------------------------------------------------------------------------

/** Writes the family's switch, inside the family lock. Returns the old value. */
async function writeSharing(
  tx: DbTransaction,
  familyId: string,
  enabled: boolean,
  updatedBy: string,
): Promise<boolean> {
  const [before] = await tx
    .select({ on: familySettings.sharingEnabled })
    .from(familySettings)
    .where(eq(familySettings.familyId, familyId));
  await tx
    .insert(familySettings)
    .values({ familyId, sharingEnabled: enabled, updatedBy })
    .onConflictDoUpdate({
      target: familySettings.familyId,
      set: { sharingEnabled: enabled, updatedBy, updatedAt: new Date() },
    });
  return before?.on ?? true;
}

/**
 * The owner's "Family sharing" switch. Owner only: an admin or member is
 * refused (and audited). Only the switch changes; every mark, grant and
 * default stays as it is.
 */
export async function setFamilySharing(
  caller: FamilyCaller,
  enabled: boolean,
): Promise<ActionResult> {
  const result = await asRoleHolder(
    caller,
    "owner",
    "family.sharing.set",
    ({ tx, familyId }) => writeSharing(tx, familyId, enabled, caller.id),
  );
  if (!result.ok) return result;
  await audit(
    caller.id,
    "family.sharing.updated",
    result.data.familyId,
    { type: "family", id: result.data.familyId },
    { enabled, was: result.data.value },
  );
  return { ok: true };
}

/** A site admin's change to any family's "Family sharing" switch. */
export async function adminSetFamilySharing(
  familyId: string,
  enabled: boolean,
): Promise<ActionResult> {
  const result = await asSiteAdmin(
    "family.admin.set_sharing",
    familyId,
    (tx, adminId) => writeSharing(tx, familyId, enabled, adminId),
  );
  if (!result.ok) return result;
  await audit(
    result.data.adminId,
    "family.sharing.updated",
    familyId,
    { type: "family", id: familyId },
    { enabled, was: result.data.value, siteAdmin: true },
  );
  return { ok: true };
}

/** The site-wide "Families" switch; site admins only. */
export async function setSiteFamiliesEnabled(
  enabled: boolean,
): Promise<ActionResult> {
  const admin = await requireSiteAdmin("settings.families.save");
  if (!admin) return denied();
  const read = await readFamilySharingState(null);
  const before = read.unavailable ? null : read.site;
  await setFamilySiteSettings({ enabled }, admin.id);
  await audit(
    admin.id,
    "settings.families.updated",
    null,
    {
      type: "site",
      id: "families",
    },
    { enabled, was: before },
  );
  return { ok: true };
}
