import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  addAiProvider,
  editAiProvider,
  listAiModels,
  saveAiKey,
  saveAiSettings,
  testAiConnection,
} from "@/app/app/(hub)/admin/settings-actions";
import { actAs } from "@/lib/actions";
import { embeddingTarget } from "@/lib/ai/embed";
import { db } from "@/lib/db";
import { appAccess, userCapability } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  financeAccountShare,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { READ_TOOL_NAMES } from "@/lib/finance/assistant-pending";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import {
  ADMIN_READ,
  ADMIN_WRITE,
  FAMILY_READ,
  FAMILY_WRITE,
  FINANCE_READ,
  FINANCE_WRITE,
} from "@/lib/oauth-scopes";
import { OPENAI_BASE_URL, OPENROUTER_BASE_URL } from "@/lib/settings/ai";
import { getAiConfig } from "@/lib/settings/store";
import {
  assistantToolSpecs,
  describeAssistantCall,
  runAssistantTool,
} from "./assistant";
import { familyToolsFor, registerFamilyTools, scopesFor } from "./mcp";
import { FAMILY_TOOLS } from "./tools";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Person = typeof user.$inferSelect;

async function seedUser(role: "admin" | "user" = "user"): Promise<Person> {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `Person ${id.slice(0, 4)}`,
      email: `${id}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  return row;
}

/** Finance, as a granted app rather than a site-admin role. */
async function withFinance(person: Person) {
  await db
    .insert(appAccess)
    .values({ userId: person.id, app: "finance", grantedBy: person.id });
  return person;
}

async function withFamilyCreation(person: Person) {
  await db.insert(userCapability).values({
    userId: person.id,
    capability: "family.create",
    grantedBy: person.id,
  });
  return person;
}

async function seedFamily() {
  const owner = await withFinance(await seedUser());
  const sam = await withFinance(await seedUser());
  const viewer = await withFinance(await seedUser());
  const [family] = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name: "The Smiths",
      slug: `family-${randomUUID()}`,
    })
    .returning();
  for (const [person, role] of [
    [owner, "owner"],
    [sam, "member"],
    [viewer, "member"],
  ] as const) {
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: family.id,
      userId: person.id,
      role,
    });
  }
  const accountId = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: owner.id,
    type: "savings",
    name: "Main",
    balance: 1_000_000,
  });
  await db.insert(financeAccountShare).values({
    familyId: family.id,
    accountId,
    granteeId: sam.id,
    level: "use",
    showBalance: false,
  });
  return { owner, sam, viewer, familyId: family.id, accountId };
}

const call = (who: Person, name: string, input: Record<string, unknown> = {}) =>
  actAs(who, () =>
    runAssistantTool(name, input, {
      ownerId: who.id,
      siteAdmin: who.role === "admin",
    }),
  );

const parsed = (r: { content: string }) => JSON.parse(r.content);

async function auditFor(action: string, actorId: string) {
  return (await db.select().from(auditLogs)).filter(
    (row) => row.action === action && row.actorId === actorId,
  );
}

describe("family tool definitions", () => {
  it("has unique provider-safe names and plain JSON Schema inputs", () => {
    const names = FAMILY_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z_]{1,64}$/);
    for (const spec of assistantToolSpecs({ ownerId: "x", siteAdmin: true })) {
      expect(spec.parameters.type).toBe("object");
    }
  });

  it("marks the destructive writes and nothing that only reads", () => {
    const destructive = FAMILY_TOOLS.filter((t) => t.destructive)
      .map((t) => t.name)
      .sort();
    expect(destructive).toEqual(
      [
        "transfer_family_ownership",
        "remove_family_member",
        "leave_family",
        "delete_family",
        "withdraw_family_spend",
        "reject_family_spend",
        "admin_remove_family_member",
        "admin_transfer_family_ownership",
        "admin_delete_family",
        "admin_remove_ai_key",
        "admin_remove_ai_provider",
      ].sort(),
    );
    for (const t of FAMILY_TOOLS.filter((t) => !t.write)) {
      expect(t.destructive).toBeFalsy();
      expect(READ_TOOL_NAMES).toContain(t.name);
    }
    for (const t of FAMILY_TOOLS.filter((t) => t.write)) {
      expect(READ_TOOL_NAMES).not.toContain(t.name);
    }
  });

  it("flags admin tools and the Finance-backed ones", () => {
    for (const t of FAMILY_TOOLS) {
      expect(t.admin).toBe(t.name.startsWith("admin_"));
    }
    const finance = FAMILY_TOOLS.filter((t) => t.finance).map((t) => t.name);
    expect(finance).toContain("list_family_transactions");
    expect(finance).toContain("submit_family_spend");
    expect(finance).not.toContain("get_family");
    expect(finance).not.toContain("create_family");
  });

  it("asks for read scopes on reads and read plus write on writes", () => {
    for (const t of FAMILY_TOOLS) {
      const [read, write] = t.admin
        ? [ADMIN_READ, ADMIN_WRITE]
        : [FAMILY_READ, FAMILY_WRITE];
      const own = t.write ? [read, write] : [read];
      const finance = t.finance
        ? t.write
          ? [FINANCE_READ, FINANCE_WRITE]
          : [FINANCE_READ]
        : [];
      expect(scopesFor(t)).toEqual([...own, ...finance]);
    }
  });

  it("also demands the Finance scopes of every tool that touches Finance data", () => {
    const spend = FAMILY_TOOLS.find((t) => t.name === "approve_family_spend");
    const book = FAMILY_TOOLS.find(
      (t) => t.name === "list_family_transactions",
    );
    const plain = FAMILY_TOOLS.find((t) => t.name === "get_family");
    expect(scopesFor(spend as never)).toEqual([
      FAMILY_READ,
      FAMILY_WRITE,
      FINANCE_READ,
      FINANCE_WRITE,
    ]);
    expect(scopesFor(book as never)).toEqual([FAMILY_READ, FINANCE_READ]);
    expect(scopesFor(plain as never)).toEqual([FAMILY_READ]);
  });

  it("describes rename_family the way the service allows it", () => {
    const rename = FAMILY_TOOLS.find((t) => t.name === "rename_family");
    expect(rename?.description).toContain("Owner or admin");
  });
});

describe("MCP registration", () => {
  type Registered = {
    name: string;
    config: { annotations: Record<string, unknown> };
  };
  function fakeServer() {
    const tools: Registered[] = [];
    const server = {
      registerTool: (name: string, config: Registered["config"]) => {
        tools.push({ name, config });
      },
    };
    return { server: server as never, tools };
  }

  it("lists admin tools only for a site admin, with honest annotations", async () => {
    const plain = await seedUser();
    const admin = await seedUser("admin");

    const forPlain = fakeServer();
    registerFamilyTools(forPlain.server, plain);
    expect(forPlain.tools.some((t) => t.name.startsWith("admin_"))).toBe(false);
    expect(forPlain.tools.length).toBe(
      FAMILY_TOOLS.filter((t) => !t.admin).length,
    );

    const forAdmin = fakeServer();
    registerFamilyTools(forAdmin.server, admin);
    expect(forAdmin.tools.length).toBe(FAMILY_TOOLS.length);
    expect(familyToolsFor(plain)).toHaveLength(forPlain.tools.length);

    for (const { name, config } of forAdmin.tools) {
      const def = FAMILY_TOOLS.find((t) => t.name === name);
      expect(config.annotations.readOnlyHint).toBe(!def?.write);
      if (def?.write) {
        expect(config.annotations.destructiveHint).toBe(!!def.destructive);
      }
    }
  });
});

describe("family tools", () => {
  it("reads the caller's family with ids and their own role", async () => {
    const { owner, sam, familyId } = await seedFamily();
    const out = parsed(await call(sam, "get_family"));
    expect(out).toMatchObject({
      familyId,
      name: "The Smiths",
      myRole: "member",
    });
    expect(out.members.map((m: { userId: string }) => m.userId)).toEqual(
      expect.arrayContaining([owner.id, sam.id]),
    );
    const loner = await seedUser();
    expect(parsed(await call(loner, "get_family")).family).toBeNull();
  });

  it("writes through the action and attributes the audit entry to the caller", async () => {
    const { owner, sam } = await seedFamily();
    const result = await call(owner, "change_family_member_role", {
      memberId: sam.id,
      role: "admin",
    });
    expect(result.error).toBe(false);
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.userId, sam.id));
    expect(row.role).toBe("admin");
    expect(await auditFor("family.member.role_changed", owner.id)).toHaveLength(
      1,
    );
  });

  it("refuses a member calling an owner-only tool and audits the denial", async () => {
    const { owner, sam } = await seedFamily();
    const result = await call(sam, "change_family_member_role", {
      memberId: owner.id,
      role: "member",
    });
    expect(result.error).toBe(true);
    expect(await auditFor("family.access.denied", sam.id)).not.toHaveLength(0);
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(eq(member.userId, owner.id));
    expect(row.role).toBe("owner");
  });

  it("keeps admin tools from everyone but site admins", async () => {
    const { sam } = await seedFamily();
    const admin = await seedUser("admin");

    expect(
      assistantToolSpecs({ ownerId: sam.id }).some((s) =>
        s.name.startsWith("admin_"),
      ),
    ).toBe(false);
    expect(
      assistantToolSpecs({ ownerId: admin.id, siteAdmin: true }).some(
        (s) => s.name === "admin_list_families",
      ),
    ).toBe(true);

    // Even if a client claims to be an admin, the tool checks the role.
    const forged = await actAs(sam, () =>
      runAssistantTool(
        "admin_list_families",
        {},
        { ownerId: sam.id, siteAdmin: true },
      ),
    );
    expect(forged.error).toBe(true);
    expect(await auditFor("admin.access.denied", sam.id)).toHaveLength(1);

    const hidden = await call(sam, "admin_set_user_apps", {
      userId: sam.id,
      apps: ["finance"],
    });
    expect(hidden.error).toBe(true);

    const listed = parsed(await call(admin, "admin_list_families"));
    expect(Array.isArray(listed)).toBe(true);
  });

  it("sets a person's apps the way the admin page does", async () => {
    const admin = await seedUser("admin");
    const target = await seedUser();
    const out = await call(admin, "admin_set_user_apps", {
      userId: target.id,
      apps: ["finance"],
    });
    expect(out.error).toBe(false);
    const rows = await db
      .select({ app: appAccess.app })
      .from(appAccess)
      .where(eq(appAccess.userId, target.id));
    expect(rows.map((r) => r.app)).toEqual(["finance"]);
    expect(await auditFor("admin.user.apps_changed", admin.id)).toHaveLength(1);

    const read = parsed(
      await call(admin, "admin_list_user_apps", { search: target.email }),
    );
    expect(read).toEqual([
      expect.objectContaining({ userId: target.id, apps: ["finance"] }),
    ]);

    const bad = await call(admin, "admin_set_user_apps", {
      userId: target.id,
      apps: ["nope"],
    });
    expect(bad.error).toBe(true);
  });

  it("refuses Family data tools to someone without the Finance app", async () => {
    const { familyId } = await seedFamily();
    const noFinance = await seedUser();
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: familyId,
      userId: noFinance.id,
      role: "member",
    });
    for (const name of [
      "list_family_transactions",
      "list_shared_accounts",
      "list_pending_family_spends",
    ]) {
      const out = await call(noFinance, name);
      expect(out.error, name).toBe(true);
    }
    expect(await auditFor("app.access.denied", noFinance.id)).not.toHaveLength(
      0,
    );
    // Membership alone needs no Finance.
    expect((await call(noFinance, "get_family")).error).toBe(false);
  });

  it("submits, edits only the fields passed, and approves a spend", async () => {
    const { owner, sam, accountId } = await seedFamily();

    const spendable = parsed(await call(sam, "list_spendable_accounts"));
    expect(spendable).toEqual([
      expect.objectContaining({
        id: accountId,
        owner: { id: owner.id, name: owner.name },
      }),
    ]);

    const submitted = await call(sam, "submit_family_spend", {
      accountId,
      amount: 250.5,
      date: "2026-11-20",
      description: "Milk",
    });
    expect(submitted.error).toBe(false);
    expect(await auditFor("family.spend.submitted", sam.id)).toHaveLength(1);

    const mine = parsed(await call(sam, "list_pending_family_spends")).mine;
    expect(mine).toEqual([
      expect.objectContaining({
        amount: 250.5,
        description: "Milk",
        date: "2026-11-20",
      }),
    ]);
    const spendId = mine[0].id;

    // Only the amount changes; description and date stay.
    const edited = await call(sam, "edit_family_spend", {
      id: spendId,
      amount: 300,
    });
    expect(edited.error).toBe(false);
    const after = parsed(await call(sam, "list_pending_family_spends")).mine[0];
    expect(after).toMatchObject({
      amount: 300,
      description: "Milk",
      date: "2026-11-20",
    });

    // Not the owner's to approve from the submitter's side.
    expect(
      (await call(sam, "approve_family_spend", { id: spendId, version: "x" }))
        .error,
    ).toBe(true);
    const waiting = parsed(await call(owner, "list_pending_family_spends"));
    expect(waiting.awaitingMyApproval).toHaveLength(1);
    const { version } = waiting.awaitingMyApproval[0];
    expect(version).toEqual(expect.any(String));

    // The card names the account and the spend instead of showing ids.
    const card = await actAs(owner, () =>
      describeAssistantCall(
        "approve_family_spend",
        { id: spendId, version },
        owner.id,
      ),
    );
    expect(card.details[0].value).toContain("Milk");
    // The fingerprint is for the tool, not for the person reading the card.
    expect(card.details.map((d) => d.label)).not.toContain("Version");

    // A version from before an edit never approves.
    expect(
      (await call(owner, "approve_family_spend", { id: spendId, version: "0" }))
        .error,
    ).toBe(true);

    expect(
      (await call(owner, "approve_family_spend", { id: spendId, version }))
        .error,
    ).toBe(false);
    const [row] = await db
      .select({ status: financeTransactions.status })
      .from(financeTransactions)
      .where(eq(financeTransactions.id, spendId));
    expect(row.status).toBe("confirmed");
    expect(await auditFor("family.spend.approved", owner.id)).toHaveLength(1);

    const book = parsed(await call(owner, "list_family_transactions"));
    expect(book.items).toEqual([
      expect.objectContaining({ amount: 300, description: "Milk" }),
    ]);
    const totals = parsed(
      await call(owner, "family_spending", { month: "2026-11" }),
    );
    expect(totals.total).toBe(300);
  });

  it("makes the owner choose when a spend is already recorded, and links on request", async () => {
    const { owner, sam, accountId, familyId } = await seedFamily();
    await call(sam, "submit_family_spend", {
      accountId,
      amount: 250.5,
      date: "2026-11-20",
      description: "Milk",
    });
    const existingId = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id: existingId,
      userId: owner.id,
      accountId,
      type: "transaction",
      direction: "debit",
      amount: 25_050,
      occurredAt: new Date("2026-11-21T06:00:00Z"),
      description: "MILK STORE",
      status: "confirmed",
      source: "gmail",
    });

    const [spend] = parsed(
      await call(owner, "list_pending_family_spends"),
    ).awaitingMyApproval;
    expect(spend.possibleDuplicates).toEqual([
      expect.objectContaining({ id: existingId, status: "confirmed" }),
    ]);
    const base = { id: spend.id, version: spend.version };

    const refused = await call(owner, "approve_family_spend", base);
    expect(refused.error).toBe(true);
    expect(refused.content).toMatch(/already recorded/);
    expect(
      (
        await call(owner, "approve_family_spend", {
          ...base,
          duplicateChoice: "link_existing",
        })
      ).error,
    ).toBe(true);

    const linked = await call(owner, "approve_family_spend", {
      ...base,
      duplicateChoice: "link_existing",
      existingId,
    });
    expect(linked.error).toBe(false);
    const [row] = await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, existingId));
    expect(row).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
      spentByUserId: sam.id,
    });
    expect(await auditFor("family.spend.linked", owner.id)).toHaveLength(1);
    const left = await db
      .select({ id: financeTransactions.id })
      .from(financeTransactions)
      .where(eq(financeTransactions.id, spend.id));
    expect(left).toEqual([]);
  });

  it("names members on a role-change card", async () => {
    const { owner, sam } = await seedFamily();
    const card = await actAs(owner, () =>
      describeAssistantCall(
        "change_family_member_role",
        { memberId: sam.id, role: "admin" },
        owner.id,
      ),
    );
    expect(card.details).toEqual([
      { label: "Member", value: sam.name },
      { label: "Role", value: "admin" },
    ]);
  });
});

describe("the family setup card tool", () => {
  it("marks dismiss_family_setup as a plain write", () => {
    const t = FAMILY_TOOLS.find((x) => x.name === "dismiss_family_setup");
    expect(t).toMatchObject({ write: true, admin: false });
    expect(t?.destructive).toBeFalsy();
  });

  it("hides the card for the caller and get_family says so", async () => {
    const person = await withFamilyCreation(await seedUser());
    expect(parsed(await call(person, "get_family"))).toMatchObject({
      family: null,
      canCreateFamily: true,
      setupCardDismissed: false,
    });
    expect((await call(person, "dismiss_family_setup")).error).toBe(false);
    expect(parsed(await call(person, "get_family"))).toMatchObject({
      setupCardDismissed: true,
    });
    expect(await auditFor("family.setup.dismissed", person.id)).toHaveLength(1);
  });
});

describe("the family-creation permission tools", () => {
  it("marks admin_set_family_creation as an admin write, not destructive", () => {
    const t = FAMILY_TOOLS.find((x) => x.name === "admin_set_family_creation");
    expect(t).toMatchObject({ admin: true, write: true });
    expect(t?.destructive).toBeFalsy();
    expect(t?.finance).toBeFalsy();
    expect(
      FAMILY_TOOLS.find((x) => x.name === "create_family")?.description,
    ).toContain("site admin");
  });

  it("shows the caller whether they may create a family", async () => {
    const person = await seedUser();
    expect(parsed(await call(person, "get_family"))).toMatchObject({
      family: null,
      canCreateFamily: false,
    });
    await withFamilyCreation(person);
    expect(parsed(await call(person, "get_family"))).toMatchObject({
      family: null,
      canCreateFamily: true,
    });
  });

  it("lets a site admin read and set it, and refuses everyone else", async () => {
    const admin = await seedUser("admin");
    const target = await seedUser();
    const other = await seedUser();

    expect(
      (
        await call(other, "admin_set_family_creation", {
          userId: target.id,
          allowed: true,
        })
      ).error,
    ).toBe(true);

    const out = await call(admin, "admin_set_family_creation", {
      userId: target.id,
      allowed: true,
    });
    expect(out.error).toBe(false);
    expect(
      await auditFor("admin.user.capability_changed", admin.id),
    ).toHaveLength(1);
    const read = parsed(
      await call(admin, "admin_list_user_apps", { search: target.email }),
    );
    expect(read).toEqual([
      expect.objectContaining({ userId: target.id, canCreateFamily: true }),
    ]);

    const onAdmin = await call(admin, "admin_set_family_creation", {
      userId: admin.id,
      allowed: false,
    });
    expect(onAdmin.error).toBe(true);
  });
});

describe("the sign-up switch tools", () => {
  it("marks them as admin tools, the setter a non-destructive write", () => {
    expect(
      FAMILY_TOOLS.find((x) => x.name === "admin_get_signup"),
    ).toMatchObject({ admin: true, write: false });
    const set = FAMILY_TOOLS.find((x) => x.name === "admin_set_signup");
    expect(set).toMatchObject({ admin: true, write: true });
    expect(set?.destructive).toBeFalsy();
  });

  it("lets a site admin read and flip it, and refuses everyone else", async () => {
    const admin = await seedUser("admin");
    const other = await seedUser();

    expect((await call(other, "admin_get_signup")).error).toBe(true);
    expect(
      (await call(other, "admin_set_signup", { enabled: true })).error,
    ).toBe(true);

    expect(
      (await call(admin, "admin_set_signup", { enabled: true })).error,
    ).toBe(false);
    expect(parsed(await call(admin, "admin_get_signup"))).toMatchObject({
      enabled: true,
    });
    expect(await auditFor("settings.signup.updated", admin.id)).toHaveLength(1);

    await call(admin, "admin_set_signup", { enabled: false });
    expect(parsed(await call(admin, "admin_get_signup"))).toMatchObject({
      enabled: false,
    });
  });
});

describe("site AI settings", () => {
  it("keeps compatible providers separate even when model IDs match", async () => {
    const admin = await seedUser("admin");
    vi.stubEnv("BACKUP_ENCRYPTION_KEY", Buffer.alloc(32, 2).toString("base64"));
    const request = vi.fn(async () =>
      Response.json({ data: [{ id: "shared" }] }),
    );
    vi.stubGlobal("fetch", request);
    try {
      const first = new FormData();
      first.set("name", "First");
      first.set("baseUrl", "https://first.example/v1/");
      first.set("apiKey", "sk-first-1111");
      expect(await actAs(admin, () => addAiProvider(first))).toEqual({
        ok: true,
      });
      const second = {
        name: "Second",
        baseUrl: "https://second.example/api/v1",
      };
      expect((await call(admin, "admin_add_ai_provider", second)).error).toBe(
        false,
      );
      expect((await call(admin, "admin_add_ai_provider", second)).error).toBe(
        true,
      );
      const view = parsed(await call(admin, "admin_get_ai_settings"));
      const findId = (name: string) =>
        Object.keys(view.providers).find(
          (id) => view.providers[id].name === name,
        ) as string;
      const one = findId("First"),
        two = findId("Second");
      expect(one).not.toEqual(two);
      expect(view.providers[one]).toEqual({
        name: "First",
        baseUrl: "https://first.example/v1",
        hasApiKey: true,
        apiKeyHint: "1111",
      });
      const key = new FormData();
      key.set("provider", two);
      key.set("baseUrl", second.baseUrl);
      key.set("apiKey", "sk-second-2222");
      expect(await actAs(admin, () => saveAiKey(key))).toEqual({ ok: true });
      expect(
        (
          await actAs(admin, () =>
            listAiModels({
              provider: one,
              baseUrl: second.baseUrl,
              apiKey: "",
            }),
          )
        ).ok,
      ).toBe(false);
      expect(request).not.toHaveBeenCalled();
      for (const [kind, provider] of [
        ["text", one],
        ["vision", two],
      ]) {
        expect(
          (await call(admin, "admin_list_ai_models", { provider })).error,
        ).toBe(false);
        expect(
          (
            await call(admin, "admin_set_ai_model", {
              kind,
              provider,
              model: "shared",
            })
          ).error,
        ).toBe(false);
      }
      expect(request).toHaveBeenNthCalledWith(
        1,
        "https://first.example/v1/models",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-first-1111",
          }),
        }),
      );
      expect(request).toHaveBeenNthCalledWith(
        2,
        "https://second.example/api/v1/models",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-second-2222",
          }),
        }),
      );
      expect((await getAiConfig())?.models).toMatchObject({
        text: { provider: one, apiKey: "sk-first-1111" },
        vision: { provider: two, apiKey: "sk-second-2222" },
      });
      const edit = (provider: string, changes: Record<string, string>) =>
        call(admin, "admin_edit_ai_provider", { provider, ...changes });
      expect((await edit("openai", { name: "Renamed" })).error).toBe(true);
      expect((await edit(one, { name: "second" })).error).toBe(true);
      expect((await edit(one, { name: "Renamed" })).error).toBe(false);
      expect(
        (await edit(one, { baseUrl: "https://changed.example/v1" })).error,
      ).toBe(true);
      expect((await getAiConfig())?.models.text).toMatchObject({
        provider: one,
        baseUrl: "https://first.example/v1",
        apiKey: "sk-first-1111",
        model: "shared",
      });
      const change = new FormData();
      change.set("provider", one);
      change.set("baseUrl", "https://changed.example/v1/");
      change.set("apiKey", "sk-new-3333");
      expect(await actAs(admin, () => editAiProvider(change))).toEqual({
        ok: true,
      });
      expect((await getAiConfig())?.models.text).toMatchObject({
        provider: one,
        baseUrl: "https://changed.example/v1",
        apiKey: "sk-new-3333",
        model: "shared",
      });
      expect(
        parsed(await call(admin, "admin_get_ai_settings")).providers[one],
      ).toMatchObject({ name: "Renamed", apiKeyHint: "3333" });
      const remove = (provider: string) =>
        call(admin, "admin_remove_ai_provider", { provider });
      expect((await remove("openai")).error).toBe(true);
      expect((await remove(one)).error).toBe(true);
      await call(admin, "admin_set_ai_model", {
        kind: "text",
        provider: one,
        model: null,
      });
      expect((await remove(one)).error).toBe(false);
      const after = parsed(await call(admin, "admin_get_ai_settings"));
      expect(after.providers[one]).toBeUndefined();
      expect(after.providers[two]).toMatchObject({
        name: "Second",
        hasApiKey: true,
      });
      expect(
        (await call(admin, "admin_list_ai_models", { provider: one })).error,
      ).toBe(true);
      expect(await auditFor("settings.ai.updated", admin.id)).toContainEqual(
        expect.objectContaining({
          metadata: expect.objectContaining({
            change: "provider_removed",
            provider: one,
          }),
        }),
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("uses the saved OpenAI key without revealing it and edits only the chosen job", async () => {
    const admin = await seedUser("admin");
    const other = await seedUser();
    vi.stubEnv("BACKUP_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    const fetchModels = vi.fn().mockResolvedValue(
      Response.json({
        data: [
          { id: "gpt-4.1-mini" },
          { id: "text-embedding-3-small" },
          { id: "whisper-1" },
          { id: "gpt-4o-realtime-preview" },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchModels);
    try {
      const save = (provider: string, key: string) => {
        const card = new FormData();
        card.set("provider", provider);
        card.set(
          "baseUrl",
          provider === "openrouter"
            ? OPENROUTER_BASE_URL
            : "https://wrong.example",
        );
        card.set("apiKey", key);
        return actAs(admin, () => saveAiKey(card));
      };
      expect(
        await Promise.all([
          save("openai", "sk-fake-secret-1234"),
          save("openrouter", "sk-other-5678"),
        ]),
      ).toEqual([{ ok: true }, { ok: true }]);
      const data = new FormData();
      data.set("openai.apiKey", "ignored");
      data.set("text.provider", "openai");
      data.set("text.model", "gpt-4.1-mini");
      data.set("vision.provider", "anthropic");
      data.set("embedding.provider", "openrouter");
      expect(await actAs(admin, () => saveAiSettings(data))).toMatchObject({
        ok: true,
      });
      expect((await call(other, "admin_get_ai_settings")).error).toBe(true);
      const view = await call(admin, "admin_get_ai_settings");
      expect(view.content).not.toContain("fake-secret");
      expect(parsed(view).providers.openai).toEqual({
        baseUrl: OPENAI_BASE_URL,
        hasApiKey: true,
        apiKeyHint: "1234",
      });
      const listed = parsed(
        await call(admin, "admin_list_ai_models", { provider: "openai" }),
      );
      expect(fetchModels).toHaveBeenCalledTimes(1);
      expect(fetchModels).toHaveBeenCalledWith(
        `${OPENAI_BASE_URL}/models`,
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-fake-secret-1234",
          }),
        }),
      );
      expect(listed.models).toMatchObject([
        { id: "gpt-4.1-mini", kinds: ["text", "vision"] },
        { id: "text-embedding-3-small", kinds: ["embedding"] },
      ]);
      const probe = {
        provider: "openrouter",
        baseUrl: "https://other.example/v1",
        apiKey: "",
      };
      expect((await actAs(admin, () => testAiConnection(probe))).ok).toBe(
        false,
      );
      expect(
        (
          await call(other, "admin_test_ai_connection", {
            provider: "openrouter",
          })
        ).error,
      ).toBe(true);
      expect(fetchModels).toHaveBeenCalledTimes(1);
      fetchModels.mockResolvedValueOnce(
        Response.json({ data: { label: "private" } }),
      );
      const checked = await call(admin, "admin_test_ai_connection", {
        provider: "openrouter",
      });
      expect(checked.error).toBe(false);
      expect(checked.content).not.toContain("private");
      expect(fetchModels).toHaveBeenLastCalledWith(
        `${OPENROUTER_BASE_URL}/key`,
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-other-5678",
          }),
        }),
      );
      fetchModels.mockResolvedValueOnce(
        new Response("secret", { status: 401 }),
      );
      const rejected = await actAs(admin, () =>
        testAiConnection({
          provider: "openai",
          baseUrl: OPENAI_BASE_URL,
          apiKey: "sk-draft",
        }),
      );
      expect(rejected).toEqual({
        ok: false,
        error: "The provider rejected the API key.",
      });
      expect(fetchModels).toHaveBeenLastCalledWith(
        `${OPENAI_BASE_URL}/models`,
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-draft",
          }),
        }),
      );
      fetchModels.mockResolvedValueOnce(Response.json({ data: [] }));
      expect(
        (await call(admin, "admin_test_ai_connection", { provider: "openai" }))
          .error,
      ).toBe(false);
      expect((await getAiConfig())?.models.text?.apiKey).toBe(
        "sk-fake-secret-1234",
      );
      const choice = { provider: "openai", model: "text-embedding-3-small" };
      expect(
        (
          await call(admin, "admin_set_ai_model", {
            kind: "embedding",
            ...choice,
          })
        ).error,
      ).toBe(false);
      expect(await embeddingTarget()).toMatchObject({
        ...choice,
        baseUrl: OPENAI_BASE_URL,
        apiKey: "sk-fake-secret-1234",
      });
      expect(parsed(await call(admin, "admin_get_ai_settings")).models).toEqual(
        { ...parsed(view).models, embedding: choice },
      );
      expect(
        (await call(other, "admin_remove_ai_key", { provider: "openai" }))
          .error,
      ).toBe(true);
      expect(
        (await call(admin, "admin_remove_ai_key", { provider: "openai" }))
          .error,
      ).toBe(false);
      const after = parsed(await call(admin, "admin_get_ai_settings"));
      expect(after.providers.openai).toMatchObject({
        hasApiKey: false,
        apiKeyHint: null,
      });
      expect(after.providers.openrouter).toMatchObject({
        hasApiKey: true,
        apiKeyHint: "5678",
      });
      expect(after.models).toEqual({
        ...parsed(view).models,
        embedding: choice,
      });
      expect(await embeddingTarget()).toBeNull();
      expect(await save("openai", "sk-replacement-4321")).toEqual({ ok: true });
      expect(await embeddingTarget()).toMatchObject({
        ...choice,
        apiKey: "sk-replacement-4321",
      });
      expect(await auditFor("settings.ai.updated", admin.id)).toHaveLength(6);
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});
