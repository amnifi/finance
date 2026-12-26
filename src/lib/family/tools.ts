import { z } from "zod";
import {
  setFamilyCreationAction,
  setUserAppsAction,
} from "@/app/app/(hub)/admin/actions";
import {
  addAiProvider,
  editAiProvider,
  listAiModels,
  readSignupSettings,
  removeAiKey,
  removeAiProvider,
  saveAiSettings,
  saveFamilySettings,
  saveSignupSettings,
  testAiConnection,
} from "@/app/app/(hub)/admin/settings-actions";
import {
  acceptInvitationAction,
  adminChangeRoleAction,
  adminDeleteFamilyAction,
  adminRemoveMemberAction,
  adminSetFamilySharingAction,
  adminTransferOwnershipAction,
  cancelInvitationAction,
  changeMemberRoleAction,
  createFamilyAction,
  declineInvitationAction,
  deleteFamilyAction,
  dismissFamilySetupAction,
  inviteMemberAction,
  leaveFamilyAction,
  provisionMemberAction,
  removeMemberAction,
  renameFamilyAction,
  setFamilySharingAction,
  transferOwnershipAction,
} from "@/app/app/(hub)/organization/actions";
import {
  approveFamilySpend,
  editFamilySpend,
  rejectFamilySpend,
  submitFamilySpend,
  withdrawFamilySpend,
} from "@/app/app/finance/family/actions";
import { type ActionResult, requireUser } from "@/lib/actions";
import { ADMIN_DENIED_ERROR, requireSiteAdmin } from "@/lib/admin/guard";
import { listUserApps } from "@/lib/admin/user-apps";
import { ACCESS_DENIED_ERROR, requireApp } from "@/lib/app-access";
import { APP_SLUGS } from "@/lib/app-slugs";
import { canCreateFamily } from "@/lib/capabilities";
import {
  day,
  type FinanceTool,
  field,
  form,
  id,
  month,
  result,
  rupees,
  ToolError,
  tool,
} from "@/lib/finance/assistant-tools";
import {
  AI_MODEL_KINDS,
  parseAiProvider,
  toAiSettingsView,
} from "@/lib/settings/ai";
import { getAiSettings } from "@/lib/settings/store";
import { getFamilyFor } from "./access";
import {
  familyTotals,
  listFamilyTransactions,
  listSharedAccounts,
} from "./finance-queries";
import { FAMILY_MEMBER_LIMIT, roleAtLeast } from "./limits";
import {
  listAllFamilies,
  listFamilyInvitations,
  listMyInvitations,
} from "./service";
import { isFamilySetupDismissed } from "./setup";
import {
  FAMILY_SHARING_UNAVAILABLE_MESSAGE,
  familySharingState,
  sharingOffMessage,
} from "./sharing";
import {
  type DuplicateChoice,
  listMyPendingSpends,
  listSpendableAccounts,
  listSpendsAwaitingMe,
} from "./spend-service";

/**
 * What the assistant and MCP clients can do with a family: the same reads
 * and the same server actions the Family pages use, so role checks, locks,
 * app access and the audit log stay where they already are. Each tool acts
 * as the caller (`requireUser`, which `actAs` points at the token's user for
 * MCP) and the services re-read the caller's current role on every call, so
 * nothing here caches a permission.
 *
 * Family tools act on the caller's family, never on the Finance switcher:
 * Finance tools always act on My Finance. Amounts are rupees, dates are
 * `YYYY-MM-DD` in the finance time zone.
 */

export type FamilyTool = FinanceTool & {
  /** Site-admin tool: hidden from everyone else and refused on every call. */
  admin: boolean;
  /** Reads or posts Finance data, so the caller needs the Finance app. */
  finance: boolean;
};

type Definition<S extends z.ZodObject> = Omit<
  FamilyTool,
  "input" | "run" | "admin" | "finance"
> & {
  input: S;
  admin?: boolean;
  finance?: boolean;
  run: (input: z.infer<S>) => Promise<unknown>;
};

function familyTool<S extends z.ZodObject>(def: Definition<S>): FamilyTool {
  const { admin = false, finance = false, run, ...rest } = def;
  const base = tool({ ...rest, run: async (input) => run(input) });
  return {
    ...base,
    admin,
    finance,
    run: async (input, ctx) => {
      if (finance) {
        const caller = await requireUser();
        if (!(await requireApp(caller, "finance", `family.tool.${def.name}`))) {
          throw new ToolError(ACCESS_DENIED_ERROR);
        }
      }
      return base.run(input, ctx);
    },
  };
}

/** A read service's answer, or its refusal as text the model can act on. */
function unwrap<T>(answer: ActionResult<T>): T {
  if (!answer.ok) throw new ToolError(answer.error);
  return (answer as { data: T }).data;
}

const role = z.enum(["member", "admin"]);
const memberId = id.describe("A member's user id from get_family.");
const familyId = id.describe("A family's id from admin_list_families.");
const spendId = id.describe("A spend's id from list_pending_family_spends.");
const invitationId = id.describe(
  "An invitation's id from list_family_invitations.",
);
const empty = z.object({});

// ---------------------------------------------------------------------- reads

const getFamily = familyTool({
  name: "get_family",
  title: "Read family",
  description:
    "The caller's family: its id and name, the caller's own role (owner, admin or member), every member with user id, name, email and role, the member limit, sharingEnabled (the family's own Family sharing switch) and siteFamiliesEnabled (the site admin's Families switch). Sharing is live only when both are true; when it isn't, nothing is shared, the Family book and pending spends are refused, and new spending saves Personal, but marks and sharing choices are kept. Returns family null when the caller isn't in one, with canCreateFamily saying whether their site admin lets them create one. Call this first for the member ids other family tools need. Family tools act on the caller's family, whatever Finance view is on screen.",
  input: empty,
  write: false,
  run: async () => {
    const caller = await requireUser();
    const family = await getFamilyFor(caller.id);
    const state = await familySharingState(family?.familyId ?? null);
    if (!family) {
      const [mayCreate, setupDismissed] = await Promise.all([
        canCreateFamily(caller),
        isFamilySetupDismissed(caller.id),
      ]);
      return {
        family: null,
        canCreateFamily: mayCreate,
        siteFamiliesEnabled: state.site,
        setupCardDismissed: setupDismissed,
        message: !state.site
          ? sharingOffMessage(state)
          : mayCreate
            ? "The caller isn't in a family. They can create one (create_family) or accept an invitation (list_family_invitations)."
            : "The caller isn't in a family and their site admin hasn't allowed them to create one. They can accept an invitation (list_family_invitations).",
      };
    }
    return {
      familyId: family.familyId,
      name: family.name,
      myRole: family.role,
      sharingEnabled: state.family,
      siteFamiliesEnabled: state.site,
      ...(state.unavailable
        ? { message: FAMILY_SHARING_UNAVAILABLE_MESSAGE }
        : {}),
      memberLimit: FAMILY_MEMBER_LIMIT,
      members: family.members.map((m) => ({
        userId: m.userId,
        name: m.name,
        email: m.email,
        role: m.role,
        joinedAt: m.joinedAt,
      })),
    };
  },
});

const listFamilyInvitationsTool = familyTool({
  name: "list_family_invitations",
  title: "Read family invitations",
  description:
    "Pending family invitations: toMe are addressed to the caller's verified email (answer them with respond_to_family_invitation); sentByMyFamily lists the family's own open invitations and is only filled for a family owner or admin, who can cancel them with cancel_family_invitation. Each has an id.",
  input: empty,
  write: false,
  run: async () => {
    const caller = await requireUser();
    const toMe = await listMyInvitations(caller);
    const family = await getFamilyFor(caller.id);
    const sentByMyFamily =
      family && roleAtLeast(family.role, "admin")
        ? unwrap(await listFamilyInvitations(caller))
        : null;
    return { toMe, sentByMyFamily };
  },
});

const listFamilyTransactionsTool = familyTool({
  name: "list_family_transactions",
  title: "Read Family book",
  description:
    "The Family book: confirmed Family spending of every member of the caller's family, newest first, 50 a page. Read-only aggregation: it never shows personal spending, pending spends, notes or bank references, and categories are the owner's category names. Amounts are rupees. Filter by from/to (YYYY-MM-DD), memberId (the spender, from get_family), categoryLabel or a description search; pass the returned nextCursor as cursor for the next page. Needs the Finance app.",
  input: z.object({
    from: day.optional(),
    to: day.optional(),
    memberId: id.optional(),
    categoryLabel: z.string().min(1).max(120).optional(),
    search: z.string().min(1).max(100).optional(),
    cursor: z.string().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  write: false,
  finance: true,
  run: async (input) =>
    unwrap(await listFamilyTransactions(await requireUser(), input)),
});

const familySpendingTool = familyTool({
  name: "family_spending",
  title: "Read Family spending",
  description:
    "What the family spent in one month (YYYY-MM): total in rupees, by person (with user ids) and by category name. Confirmed Family spending only; a pending spend counts once its owner approves it. Needs the Finance app.",
  input: z.object({ month }),
  write: false,
  finance: true,
  run: async (input) =>
    unwrap(await familyTotals(await requireUser(), { month: input.month })),
});

const listSharedAccountsTool = familyTool({
  name: "list_shared_accounts",
  title: "Read shared accounts",
  description:
    "Accounts other family members have shared with the caller, with the owner, the level (view or use) and, only where the owner allows it, the balance in rupees. These are not the caller's own accounts (list_accounts). Needs the Finance app.",
  input: empty,
  write: false,
  finance: true,
  run: async () => unwrap(await listSharedAccounts(await requireUser())),
});

const listPendingFamilySpendsTool = familyTool({
  name: "list_pending_family_spends",
  title: "Read pending family spends",
  description:
    "Spends on someone else's account that are not posted yet: mine are the caller's own submissions waiting for an owner (withdraw or edit them), awaitingMyApproval are spends on the caller's accounts waiting for the caller to approve or reject. Nothing posts to a balance until the owner approves. Each has an id and a version; approve_family_spend needs that version back. Each awaitingMyApproval spend lists possibleDuplicates: rows already on the caller's account with the same amount within two days (a card charge Gmail or the caller already recorded); when it isn't empty, approving needs an explicit duplicateChoice or posting would count it twice. While Family sharing is off the rows are kept and can still be withdrawn or rejected, but not submitted, edited or approved. Needs the Finance app.",
  input: empty,
  write: false,
  finance: true,
  run: async () => {
    const caller = await requireUser();
    return {
      mine: unwrap(await listMyPendingSpends(caller)),
      awaitingMyApproval: unwrap(await listSpendsAwaitingMe(caller)),
    };
  },
});

const listSpendableAccountsTool = familyTool({
  name: "list_spendable_accounts",
  title: "Read spendable accounts",
  description:
    "Accounts of other family members the caller may record spending on (they granted Can use), with account id and owner. Call this first for the accountId submit_family_spend needs. Needs the Finance app.",
  input: empty,
  write: false,
  finance: true,
  run: async () => unwrap(await listSpendableAccounts(await requireUser())),
});

// --------------------------------------------------------------- membership

const createFamilyTool = familyTool({
  name: "create_family",
  title: "Create family",
  description:
    "Create a family with the caller as its owner. Only people their site admin has allowed can do this (get_family shows canCreateFamily when they have no family); anyone else can still join by invitation. A person can be in only one family; this fails if the caller is already in one. Then invite people with invite_family_member or provision_family_member.",
  input: z.object({ name: z.string().min(1).max(120) }),
  write: true,
  run: (input) => result(createFamilyAction(input.name), "Family created."),
});

const dismissFamilySetupTool = familyTool({
  name: "dismiss_family_setup",
  title: "Hide the family setup card",
  description:
    "Hide the \"Set up your family\" card on the caller's Finance Overview, for them only. Use it when someone who can create a family says they don't want the prompt (get_family shows canCreateFamily and setupCardDismissed). It doesn't change anything else: the setup steps stay available, so create_family, invite_family_member or provision_family_member, set_family_default and set_account_sharing still work.",
  input: empty,
  write: true,
  run: () => result(dismissFamilySetupAction(), "Family setup card hidden."),
});

const renameFamilyTool = familyTool({
  name: "rename_family",
  title: "Rename family",
  description: "Rename the caller's family. Owner or admin only.",
  input: z.object({ name: z.string().min(1).max(120) }),
  write: true,
  run: (input) => result(renameFamilyAction(input.name), "Family renamed."),
});

const provisionMemberTool = familyTool({
  name: "provision_family_member",
  title: "Create family member",
  description:
    "Create an account for someone who has none and add them to the caller's family as member or admin. An email is sent to that address with a link to choose a password; they have Finance only. Owner or admin only. For someone who already has an account, use invite_family_member instead. Asking again for an address that was provisioned but never signed in resends the link.",
  input: z.object({
    name: z.string().min(1).max(120),
    email: z.string().min(3).max(254),
    role: role.default("member"),
  }),
  write: true,
  run: (input) =>
    result(
      provisionMemberAction(input),
      "Account created and added to the family; an email with a link to set a password was sent.",
    ),
});

const inviteMemberTool = familyTool({
  name: "invite_family_member",
  title: "Invite to family",
  description:
    "Invite an existing Finance user, by their email, to join the caller's family as member or admin. They see it under list_family_invitations once their email is verified. Owner or admin only.",
  input: z.object({
    email: z.string().min(3).max(254),
    role: role.default("member"),
  }),
  write: true,
  run: (input) => result(inviteMemberAction(input), "Invitation sent."),
});

const respondToInvitationTool = familyTool({
  name: "respond_to_family_invitation",
  title: "Answer family invitation",
  description:
    "Accept or decline an invitation addressed to the caller (id from list_family_invitations, toMe). Accepting makes the caller a member and fails if they are already in a family. Declining is final for that invitation.",
  input: z.object({
    invitationId,
    response: z.enum(["accept", "decline"]),
  }),
  write: true,
  run: (input) =>
    input.response === "accept"
      ? result(
          acceptInvitationAction(input.invitationId),
          "Invitation accepted.",
        )
      : result(
          declineInvitationAction(input.invitationId),
          "Invitation declined.",
        ),
});

const cancelInvitationTool = familyTool({
  name: "cancel_family_invitation",
  title: "Cancel family invitation",
  description:
    "Withdraw an invitation the caller's family sent (id from list_family_invitations, sentByMyFamily). Owner or admin only.",
  input: z.object({ invitationId }),
  write: true,
  run: (input) =>
    result(cancelInvitationAction(input.invitationId), "Invitation cancelled."),
});

const changeMemberRoleTool = familyTool({
  name: "change_family_member_role",
  title: "Change member role",
  description:
    "Make a family member an admin or a plain member (ids from get_family). Owner only; the owner's own role moves with transfer_family_ownership.",
  input: z.object({ memberId, role }),
  write: true,
  run: (input) =>
    result(changeMemberRoleAction(input.memberId, input.role), "Role changed."),
});

const transferOwnershipTool = familyTool({
  name: "transfer_family_ownership",
  title: "Transfer family ownership",
  description:
    "Make another member the family's owner; the caller becomes an admin. Owner only, and only the new owner can undo it.",
  input: z.object({ memberId }),
  write: true,
  destructive: true,
  run: (input) =>
    result(transferOwnershipAction(input.memberId), "Ownership transferred."),
});

const removeMemberTool = familyTool({
  name: "remove_family_member",
  title: "Remove family member",
  description:
    "Remove a member from the caller's family (id from get_family). Owner or admin only; an admin can't remove another admin or the owner. Their Family sharing and pending spends end with the membership; their records stay theirs.",
  input: z.object({ memberId }),
  write: true,
  destructive: true,
  run: (input) => result(removeMemberAction(input.memberId), "Member removed."),
});

const leaveFamilyTool = familyTool({
  name: "leave_family",
  title: "Leave family",
  description:
    "The caller leaves their family. The owner can't leave: transfer ownership or delete the family first. Their shared spending leaves the Family book and their account sharing ends.",
  input: empty,
  write: true,
  destructive: true,
  run: () => result(leaveFamilyAction(), "You left the family."),
});

const setFamilySharingTool = familyTool({
  name: "set_family_sharing",
  title: "Turn Family sharing on or off",
  description:
    "Owner only: switch the caller's family's Family sharing on or off (get_family shows sharingEnabled and siteFamiliesEnabled). Off hides, it never deletes: nothing is shared, the Family book and pending spends are refused, new spending saves Personal and a Family request is refused, while Family marks, account sharing and defaults are kept, so turning it back on restores them exactly. Membership (invite, roles, leave, delete) keeps working. A site admin's Families switch overrides it. Say what off does before changing it.",
  input: z.object({ enabled: z.boolean() }),
  write: true,
  run: (input) =>
    result(
      setFamilySharingAction(input.enabled),
      input.enabled ? "Family sharing is on." : "Family sharing is off.",
    ),
});

const deleteFamilyTool = familyTool({
  name: "delete_family",
  title: "Delete family",
  description:
    "Delete the caller's family for everyone: memberships, invitations, account sharing and pending spends end. Owner only. Personal records are untouched.",
  input: empty,
  write: true,
  destructive: true,
  run: () => result(deleteFamilyAction(), "Family deleted."),
});

// ------------------------------------------------------------------- spending

const submitSpendTool = familyTool({
  name: "submit_family_spend",
  title: "Submit family spend",
  description:
    "Record an expense on another family member's account (accountId from list_spendable_accounts). It stays pending and posts to nobody's balance until the account's owner approves it (approve_family_spend). Amount in rupees, date YYYY-MM-DD. To spend on the caller's own account use save_transaction instead. Needs the Finance app.",
  input: z.object({
    accountId: id,
    amount: rupees.positive(),
    date: day,
    description: z.string().min(1).max(200),
  }),
  write: true,
  finance: true,
  run: (input) =>
    result(
      submitFamilySpend(
        form({
          accountId: input.accountId,
          amount: field(input.amount),
          date: input.date,
          description: input.description,
        }),
      ),
      "Submitted. It posts only when the account's owner approves it.",
    ),
});

const editSpendTool = familyTool({
  name: "edit_family_spend",
  title: "Edit pending family spend",
  description:
    "Change a pending spend the caller submitted (id from list_pending_family_spends, mine) while it still waits for the owner. Only the fields passed change. Needs the Finance app.",
  input: z.object({
    id: spendId,
    amount: rupees.positive().optional(),
    date: day.optional(),
    description: z.string().min(1).max(200).optional(),
  }),
  write: true,
  finance: true,
  run: async (input) => {
    const caller = await requireUser();
    const current = unwrap(await listMyPendingSpends(caller)).find(
      (spend) => spend.id === input.id,
    );
    if (!current) {
      throw new ToolError(
        "That isn't one of your pending spends. Look it up with list_pending_family_spends.",
      );
    }
    return result(
      editFamilySpend(
        input.id,
        form({
          amount: field(input.amount ?? current.amount),
          date: input.date ?? current.date,
          description: input.description ?? current.description,
        }),
      ),
      "Pending spend updated.",
    );
  },
});

const withdrawSpendTool = familyTool({
  name: "withdraw_family_spend",
  title: "Withdraw family spend",
  description:
    "Withdraw (delete) a pending spend the caller submitted, before its owner decides. Needs the Finance app.",
  input: z.object({ id: spendId }),
  write: true,
  destructive: true,
  finance: true,
  run: (input) =>
    result(withdrawFamilySpend(input.id), "Pending spend withdrawn."),
});

const approveSpendTool = familyTool({
  name: "approve_family_spend",
  title: "Approve family spend",
  description:
    "Approve a pending spend on the caller's own account (id from list_pending_family_spends, awaitingMyApproval): it posts to the account's balance now, as Family spending. version is the exact value from list_pending_family_spends for that spend (never guess or reuse an old one): if the submitter changed the spend, or a possible duplicate appeared, since, approval is refused and the list must be read again. categoryId optionally files it under one of the caller's categories (list_categories). If the spend has possibleDuplicates, show them to the caller and pass their choice as duplicateChoice, or the approval is refused: approve_anyway posts it as well (the other row stays, so the purchase is counted twice unless they really are two purchases); link_existing with existingId (a possibleDuplicates id whose status is confirmed) marks that existing row as the Family spend by the submitter and removes the pending one without posting, so nothing is counted twice. Only the account's owner can approve. Needs the Finance app.",
  input: z.object({
    id: spendId,
    version: z.string().min(1).max(64),
    categoryId: id.nullable().optional(),
    duplicateChoice: z
      .enum(["approve_anyway", "link_existing"])
      .optional()
      .describe("Required when the spend has possibleDuplicates."),
    existingId: id
      .optional()
      .describe(
        "With link_existing: the possibleDuplicates id to link the spend to.",
      ),
  }),
  write: true,
  finance: true,
  run: (input) => {
    if (input.duplicateChoice === "link_existing" && !input.existingId) {
      throw new ToolError(
        "Pass existingId (from possibleDuplicates) with link_existing.",
      );
    }
    const duplicate: DuplicateChoice | undefined =
      input.duplicateChoice === "link_existing" && input.existingId
        ? { action: "link", transactionId: input.existingId }
        : input.duplicateChoice === "approve_anyway"
          ? { action: "approve_anyway" }
          : undefined;
    return result(
      approveFamilySpend(
        input.id,
        input.version,
        input.categoryId ?? null,
        duplicate,
      ),
      input.duplicateChoice === "link_existing"
        ? "Linked to the existing entry; nothing was posted twice."
        : "Approved and posted to the account.",
    );
  },
});

const rejectSpendTool = familyTool({
  name: "reject_family_spend",
  title: "Reject family spend",
  description:
    "Reject a pending spend on the caller's own account: it is removed and nothing posts. The submitter has to submit again. Needs the Finance app.",
  input: z.object({ id: spendId }),
  write: true,
  destructive: true,
  finance: true,
  run: (input) => result(rejectFamilySpend(input.id), "Spend rejected."),
});

// ----------------------------------------------------------------- site admin

const adminListFamiliesTool = familyTool({
  name: "admin_list_families",
  title: "Admin: read families",
  description:
    "Site admins only: every family on this install with id, name, owner, member count, pending invitations, sharingEnabled (its own Family sharing switch; the site-wide Families switch is siteFamiliesEnabled in get_family) and each member's user id, name, email and role. Membership only; it never shows anyone's Finance. Call this first for the ids the admin_* family tools need.",
  input: empty,
  write: false,
  admin: true,
  run: async () => unwrap(await listAllFamilies()),
});

const adminChangeRoleTool = familyTool({
  name: "admin_change_family_role",
  title: "Admin: change family role",
  description:
    "Site admins only: make a member of any family an admin or a plain member (ids from admin_list_families). The owner's role moves with admin_transfer_family_ownership.",
  input: z.object({ familyId, memberId, role }),
  write: true,
  admin: true,
  run: (input) =>
    result(
      adminChangeRoleAction(input.familyId, input.memberId, input.role),
      "Role changed.",
    ),
});

const adminRemoveMemberTool = familyTool({
  name: "admin_remove_family_member",
  title: "Admin: remove family member",
  description:
    "Site admins only: remove a member from any family (ids from admin_list_families). The owner can't be removed; transfer or delete first.",
  input: z.object({ familyId, memberId }),
  write: true,
  destructive: true,
  admin: true,
  run: (input) =>
    result(
      adminRemoveMemberAction(input.familyId, input.memberId),
      "Member removed.",
    ),
});

const adminTransferOwnershipTool = familyTool({
  name: "admin_transfer_family_ownership",
  title: "Admin: transfer family ownership",
  description:
    "Site admins only: make another member of a family its owner (ids from admin_list_families); the previous owner becomes an admin.",
  input: z.object({ familyId, memberId }),
  write: true,
  destructive: true,
  admin: true,
  run: (input) =>
    result(
      adminTransferOwnershipAction(input.familyId, input.memberId),
      "Ownership transferred.",
    ),
});

const adminDeleteFamilyTool = familyTool({
  name: "admin_delete_family",
  title: "Admin: delete family",
  description:
    "Site admins only: delete a family for everyone in it (id from admin_list_families). Memberships, invitations, account sharing and pending spends end; personal records are untouched.",
  input: z.object({ familyId }),
  write: true,
  destructive: true,
  admin: true,
  run: (input) =>
    result(adminDeleteFamilyAction(input.familyId), "Family deleted."),
});

const adminSetFamilySharingTool = familyTool({
  name: "admin_set_family_sharing",
  title: "Admin: turn a family's sharing on or off",
  description:
    "Site admins only: switch one family's Family sharing on or off (id from admin_list_families, which shows each family's sharingEnabled). Off hides, it never deletes: marks, account sharing and defaults are kept and turning it back on restores them. Its owner can change it too (set_family_sharing).",
  input: z.object({ familyId, enabled: z.boolean() }),
  write: true,
  admin: true,
  run: (input) =>
    result(
      adminSetFamilySharingAction(input.familyId, input.enabled),
      input.enabled ? "Family sharing is on." : "Family sharing is off.",
    ),
});

const adminSetFamiliesEnabledTool = familyTool({
  name: "admin_set_families_enabled",
  title: "Admin: turn Families on or off site-wide",
  description:
    "Site admins only: the site-wide Families switch (on by default; admin_list_families shows siteFamiliesEnabled). Off hides the feature for everyone: no family can be created, no one provisioned, invited or accepted, no sharing happens anywhere, and the Family nav item is hidden for non-admins. Nothing is deleted: families, marks, grants and defaults are kept, and turning it back on restores everything. Site admins still manage membership. Confirm with the admin first: it affects every account.",
  input: z.object({ enabled: z.boolean() }),
  write: true,
  admin: true,
  run: (input) =>
    result(
      saveFamilySettings(form({ enabled: input.enabled ? "1" : "0" })),
      input.enabled
        ? "Families are on for this site."
        : "Families are off for this site.",
    ),
});

const adminListUserAppsTool = familyTool({
  name: "admin_list_user_apps",
  title: "Admin: read app access",
  description:
    "Site admins only: people on this install with user id, name, email the apps each may open (finance) and canCreateFamily. Site admins hold every app and can always create a family. Search by name or email; page with offset. Call this first for the userId admin_set_user_apps and admin_set_family_creation need.",
  input: z.object({
    search: z.string().min(1).max(100).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  write: false,
  admin: true,
  run: async (input) =>
    unwrap(
      await listUserApps({
        search: input.search,
        limit: input.limit ?? 50,
        offset: input.offset ?? 0,
      }),
    ),
});

const adminSetUserAppsTool = familyTool({
  name: "admin_set_user_apps",
  title: "Admin: set app access",
  description: `Site admins only: set exactly which apps a user may open (${APP_SLUGS.join(", ")}); apps left out are removed, so read the current set with admin_list_user_apps first. Site admins always have every app and can't be edited. Takes effect on the user's next request.`,
  input: z.object({
    userId: id,
    apps: z.array(z.enum(APP_SLUGS)).max(APP_SLUGS.length),
  }),
  write: true,
  admin: true,
  run: (input) =>
    result(setUserAppsAction(input.userId, input.apps), "App access saved."),
});

const adminSetFamilyCreationTool = familyTool({
  name: "admin_set_family_creation",
  title: "Admin: allow creating a family",
  description:
    "Site admins only: allow or forbid a user from creating a family (userId from admin_list_user_apps; allowed true or false). Off by default for everyone. It only gates creating: the person can still be invited to or provisioned into a family, and keeps one they already own. Site admins can always create one and can't be edited.",
  input: z.object({ userId: id, allowed: z.boolean() }),
  write: true,
  admin: true,
  run: (input) =>
    result(
      setFamilyCreationAction(input.userId, input.allowed),
      input.allowed
        ? "The user can now create a family."
        : "The user can no longer create a family.",
    ),
});

async function adminAiSettings() {
  if (!(await requireSiteAdmin("settings.ai.read")))
    throw new ToolError(ADMIN_DENIED_ERROR);
  return toAiSettingsView(await getAiSettings());
}

const adminGetAi = familyTool({
  name: "admin_get_ai_settings",
  title: "Admin: read AI settings",
  description:
    "Site admins only. Read site-wide providers, saved key status and model choices before changing AI settings. Never ask for API keys in chat. Keys are managed in Admin Settings → AI.",
  input: empty,
  write: false,
  admin: true,
  run: adminAiSettings,
});

const aiProviderId = z
  .string()
  .describe(
    "Provider ID from admin_get_ai_settings, including the custom- prefix when present.",
  );

const adminAddAiProvider = familyTool({
  name: "admin_add_ai_provider",
  title: "Admin: add an OpenAI-compatible provider",
  description:
    "Site admins only. Add a named OpenAI-compatible endpoint without credentials. Confirm the trusted API root including the version path. Have the admin save the key in Admin Settings → AI, then use admin_get_ai_settings for the ID.",
  input: z.object({
    name: z.string().trim().min(1).max(60),
    baseUrl: z.string(),
  }),
  write: true,
  admin: true,
  run: ({ name, baseUrl }) =>
    result(
      addAiProvider(form({ name, baseUrl })),
      "Provider added. Save its key in Admin Settings → AI.",
    ),
});

const adminEditAiProvider = familyTool({
  name: "admin_edit_ai_provider",
  title: "Admin: edit a custom AI provider",
  description:
    "Site admins only. Rename a custom provider or edit its trusted API base URL using its ID from admin_get_ai_settings. Omitted fields are preserved. For a URL change with a saved key, direct the admin to Edit provider in Admin Settings → AI to enter a replacement key.",
  input: z.object({
    provider: aiProviderId,
    name: z.string().trim().min(1).max(60).optional(),
    baseUrl: z.string().optional(),
  }),
  write: true,
  admin: true,
  run: ({ provider, name, baseUrl }) =>
    result(
      editAiProvider(form({ provider, name, baseUrl })),
      "Provider updated.",
    ),
});

const adminRemoveAiProvider = familyTool({
  name: "admin_remove_ai_provider",
  title: "Admin: remove a custom AI provider",
  description:
    "Site admins only. Delete a custom endpoint and its saved key. Get the ID from admin_get_ai_settings and switch or clear its selected models first.",
  input: z.object({ provider: aiProviderId }),
  write: true,
  destructive: true,
  admin: true,
  run: ({ provider }) =>
    result(removeAiProvider(form({ provider })), "Custom provider removed."),
});

const adminTestAiConnection = familyTool({
  name: "admin_test_ai_connection",
  title: "Admin: test an AI connection",
  description:
    "Site admins only. Check a provider’s saved endpoint and key without saving changes or generating a completion. Get its ID from admin_get_ai_settings. Public model lists may not verify key validity.",
  input: z.object({ provider: aiProviderId }),
  write: false,
  admin: true,
  run: async ({ provider }) => {
    const { providers } = await adminAiSettings();
    const id = parseAiProvider(provider);
    if (!id || !providers[id]) throw new ToolError("Unknown provider.");
    return unwrap(
      await testAiConnection({
        provider,
        baseUrl: providers[id].baseUrl,
        apiKey: "",
      }),
    );
  },
});

const adminListAiModels = familyTool({
  name: "admin_list_ai_models",
  title: "Admin: list AI models",
  description:
    "Site admins only. List model IDs and supported jobs using a provider from admin_get_ai_settings and its saved key.",
  input: z.object({ provider: aiProviderId }),
  write: false,
  admin: true,
  run: async ({ provider }) => {
    const { providers } = await adminAiSettings();
    const id = parseAiProvider(provider);
    if (!id || !providers[id]) throw new ToolError("Unknown provider.");
    if (id !== "openrouter" && !providers[id].hasApiKey)
      throw new ToolError("Save the API key in Admin Settings → AI first.");
    return unwrap(
      await listAiModels({
        provider,
        baseUrl: providers[id].baseUrl,
        apiKey: "",
      }),
    );
  },
});

const adminSetAiModel = familyTool({
  name: "admin_set_ai_model",
  title: "Admin: change a site-wide AI model",
  description:
    "Site admins only. Set one job's provider and model for everyone. Use admin_get_ai_settings and admin_list_ai_models first. Pass null for model to disable this job. Changing provider changes where data is sent.",
  input: z.object({
    kind: z.enum(AI_MODEL_KINDS),
    provider: aiProviderId,
    model: z.string().trim().min(1).max(200).nullable(),
  }),
  write: true,
  admin: true,
  run: async (input) => {
    const data = form({
      [`${input.kind}.provider`]: input.provider,
      [`${input.kind}.model`]: input.model ?? "",
    });
    return result(saveAiSettings(data), "AI model settings saved.");
  },
});

const adminRemoveAiKey = familyTool({
  name: "admin_remove_ai_key",
  title: "Admin: remove a provider API key",
  description:
    "Site admins only. Remove one saved API key after confirming the provider from admin_get_ai_settings. Jobs using it stop until a replacement is saved in Admin Settings → AI. Other keys and model choices stay intact.",
  input: z.object({ provider: aiProviderId }),
  write: true,
  destructive: true,
  admin: true,
  run: ({ provider }) =>
    result(removeAiKey(form({ provider })), "Provider API key removed."),
});

const adminGetSignupTool = familyTool({
  name: "admin_get_signup",
  title: "Admin: read the sign-up switch",
  description:
    "Site admins only: whether people may create their own account on this install (enabled; off by default) and whether Google sign-in is configured (googleSignIn). Change it with admin_set_signup.",
  input: empty,
  write: false,
  admin: true,
  run: async () => unwrap(await readSignupSettings()),
});

const adminSetSignupTool = familyTool({
  name: "admin_set_signup",
  title: "Admin: turn sign-up on or off",
  description:
    "Site admins only: the site-wide sign-up switch. On lets anyone create an account with an email and password (after confirming the email) or with Google (when googleSignIn is configured); new accounts get the Finance app. Off refuses every new self-service account; existing accounts still sign in with a password or Google, and admins still create accounts. Read the current state with admin_get_signup. Confirm with the admin first: it affects who can join the install.",
  input: z.object({ enabled: z.boolean() }),
  write: true,
  admin: true,
  run: (input) =>
    result(
      saveSignupSettings(form({ enabled: input.enabled ? "1" : "0" })),
      input.enabled
        ? "Sign-up is open: people can create their own account."
        : "Sign-up is closed: only admins can create accounts.",
    ),
});

export const FAMILY_TOOLS: FamilyTool[] = [
  getFamily,
  listFamilyInvitationsTool,
  listFamilyTransactionsTool,
  familySpendingTool,
  listSharedAccountsTool,
  listPendingFamilySpendsTool,
  listSpendableAccountsTool,
  createFamilyTool,
  dismissFamilySetupTool,
  renameFamilyTool,
  provisionMemberTool,
  inviteMemberTool,
  respondToInvitationTool,
  cancelInvitationTool,
  changeMemberRoleTool,
  transferOwnershipTool,
  removeMemberTool,
  leaveFamilyTool,
  setFamilySharingTool,
  deleteFamilyTool,
  submitSpendTool,
  editSpendTool,
  withdrawSpendTool,
  approveSpendTool,
  rejectSpendTool,
  adminListFamiliesTool,
  adminChangeRoleTool,
  adminRemoveMemberTool,
  adminTransferOwnershipTool,
  adminDeleteFamilyTool,
  adminSetFamilySharingTool,
  adminSetFamiliesEnabledTool,
  adminListUserAppsTool,
  adminSetUserAppsTool,
  adminSetFamilyCreationTool,
  adminGetAi,
  adminAddAiProvider,
  adminEditAiProvider,
  adminRemoveAiProvider,
  adminListAiModels,
  adminTestAiConnection,
  adminSetAiModel,
  adminRemoveAiKey,
  adminGetSignupTool,
  adminSetSignupTool,
];

const byName = new Map(FAMILY_TOOLS.map((t) => [t.name, t]));

export function findFamilyTool(name: string): FamilyTool | undefined {
  return byName.get(name);
}
