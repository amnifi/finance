import { describe, expect, it, vi } from "vitest";
import { FAMILY_TOOLS } from "@/lib/family/tools";
import { READ_TOOL_NAMES } from "./assistant-pending";
import { FINANCE_TOOLS, runTool, toolSpecs } from "./assistant-tools";

// The tools import the server actions, which import the auth server; none
// of these tests reaches a session.
vi.mock("@/lib/auth", () => ({ auth: {} }));

describe("finance assistant tools", () => {
  it("has unique names the providers accept", () => {
    const names = FINANCE_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z_]{1,64}$/);
  });

  it("describes every input as a plain JSON Schema object", () => {
    for (const spec of toolSpecs()) {
      expect(spec.parameters.type).toBe("object");
      expect(spec.parameters).not.toHaveProperty("$schema");
    }
  });

  it("tells the model which tools wait for approval", () => {
    const save = toolSpecs().find((s) => s.name === "save_transaction");
    const search = toolSpecs().find((s) => s.name === "search_transactions");
    expect(save?.description).toMatch(/approves/);
    expect(search?.description).not.toMatch(/approves/);
  });

  it("lists exactly the read-only tools for the chat page", () => {
    expect(
      [...FINANCE_TOOLS, ...FAMILY_TOOLS]
        .filter((t) => !t.write)
        .map((t) => t.name)
        .sort(),
    ).toEqual([...READ_TOOL_NAMES].sort());
  });

  it("marks every delete as destructive", () => {
    for (const t of FINANCE_TOOLS.filter((t) => t.name.startsWith("delete_"))) {
      expect(t.write).toBe(true);
      expect(t.destructive).toBe(true);
    }
  });

  it("answers bad input with an error the model can read", async () => {
    const result = await runTool(
      "set_transaction_status",
      { ids: [], status: "done" },
      { ownerId: "nobody" },
    );
    expect(result.error).toBe(true);
    expect(result.content).toMatch(/Invalid input/);
    expect(
      (await runTool("no_such_tool", {}, { ownerId: "nobody" })).content,
    ).toMatch(/no tool/);
  });

  it("lets pay_settlement_item link a chosen payment or record a new one", () => {
    const pay = toolSpecs().find((s) => s.name === "pay_settlement_item");
    expect(Object.keys(pay?.parameters.properties ?? {}).sort()).toEqual([
      "amount",
      "id",
      "recordNew",
      "transactionId",
    ]);
    expect(pay?.description).toMatch(/needsChoice/);
    const undo = FINANCE_TOOLS.find((t) => t.name === "undo_settlement_item");
    expect(undo?.destructive).toBe(true);
    expect(undo?.description).toMatch(/never deleted/);
  });

  it("lets a settlement line be marked as repeating or not", () => {
    for (const name of ["add_settlement_item", "edit_settlement_item"]) {
      const spec = toolSpecs().find((s) => s.name === name);
      expect(spec?.parameters.properties).toHaveProperty("repeats");
    }
    expect(
      toolSpecs().find((s) => s.name === "start_settlement")?.description,
    ).toMatch(/repeats/);
  });

  it("lets delete_category take a reassignment target", () => {
    const spec = toolSpecs().find((s) => s.name === "delete_category");
    expect(spec?.parameters).toMatchObject({
      required: ["id"],
      properties: { reassignToCategoryId: { type: "string" } },
    });
    expect(spec?.description).toMatch(/merchant rules/);
    const tool = FINANCE_TOOLS.find((t) => t.name === "delete_category");
    expect(tool?.destructive).toBe(true);
    expect(tool?.input.safeParse({ id: "a" }).success).toBe(true);
    expect(
      tool?.input.safeParse({ id: "a", reassignToCategoryId: "b" }).success,
    ).toBe(true);
  });

  it("keeps list_categories read-only", () => {
    expect(FINANCE_TOOLS.find((t) => t.name === "list_categories")?.write).toBe(
      false,
    );
  });

  it("maps the batch category tools", () => {
    const byName = (n: string) => FINANCE_TOOLS.find((t) => t.name === n);
    expect(byName("move_categories")?.write).toBe(true);
    expect(
      byName("move_categories")?.input.safeParse({ ids: ["a"], parentId: null })
        .success,
    ).toBe(true);
    expect(
      byName("move_categories")?.input.safeParse({ ids: [], parentId: "p" })
        .success,
    ).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => `c${i}`);
    expect(
      byName("delete_categories")?.input.safeParse({ ids: many }).success,
    ).toBe(false);
    expect(byName("delete_categories")?.destructive).toBe(true);
    expect(
      byName("delete_categories")?.input.safeParse({
        ids: ["a", "b"],
        reassignToCategoryId: "c",
      }).success,
    ).toBe(true);
    const needWant = byName("set_categories_need_want");
    expect(needWant?.write).toBe(true);
    expect(
      needWant?.input.safeParse({ ids: ["a"], value: "auto" }).success,
    ).toBe(true);
    expect(
      needWant?.input.safeParse({ ids: ["a"], value: "maybe" }).success,
    ).toBe(false);
  });

  it("takes a scope on save and confirm, with personal and family the only answers", () => {
    const byName = (n: string) => FINANCE_TOOLS.find((t) => t.name === n);
    for (const name of ["save_transaction", "set_transaction_status"]) {
      const input = byName(name)?.input;
      const base =
        name === "save_transaction" ? {} : { ids: ["a"], status: "confirmed" };
      expect(input?.safeParse({ ...base, scope: "family" }).success).toBe(true);
      expect(input?.safeParse({ ...base, scope: "personal" }).success).toBe(
        true,
      );
      expect(input?.safeParse({ ...base, scope: "team" }).success).toBe(false);
      expect(input?.safeParse(base).success).toBe(true);
    }
  });

  it("adds the sharing tools as non-destructive writes", () => {
    const byName = (n: string) => FINANCE_TOOLS.find((t) => t.name === n);
    for (const name of [
      "set_transaction_scope",
      "set_account_sharing",
      "set_account_default_scope",
      "set_family_default",
    ]) {
      expect(byName(name)?.write).toBe(true);
      expect(byName(name)?.destructive).toBeFalsy();
    }
    const scope = byName("set_transaction_scope")?.input;
    expect(scope?.safeParse({ ids: ["a"], scope: "family" }).success).toBe(
      true,
    );
    expect(
      scope?.safeParse({ ids: ["a"], scope: "family", confirm: true }).success,
    ).toBe(true);
    expect(
      scope?.safeParse({
        ids: Array.from({ length: 51 }, (_, i) => `t${i}`),
        scope: "family",
      }).success,
    ).toBe(false);

    const sharing = byName("set_account_sharing")?.input;
    expect(
      sharing?.safeParse({ accountId: "a", memberId: "m", level: "view" })
        .success,
    ).toBe(true);
    expect(
      sharing?.safeParse({
        accountId: "a",
        memberId: "m",
        level: "use",
        showBalance: true,
      }).success,
    ).toBe(true);
    expect(
      sharing?.safeParse({ accountId: "a", memberId: "m", level: "admin" })
        .success,
    ).toBe(false);

    const standing = byName("set_account_default_scope")?.input;
    expect(standing?.safeParse({ accountId: "a", scope: null }).success).toBe(
      true,
    );
    expect(standing?.safeParse({ accountId: "a" }).success).toBe(false);

    const preference = byName("set_family_default")?.input;
    expect(preference?.safeParse({ preference: "ask" }).success).toBe(true);
    expect(preference?.safeParse({ preference: "maybe" }).success).toBe(false);
  });

  it("reads and changes the daily summary through honest tools", () => {
    const byName = (name: string) => FINANCE_TOOLS.find((t) => t.name === name);
    expect(byName("get_alert_settings")?.write).toBe(false);
    const save = byName("save_alert_settings");
    expect(save?.write).toBe(true);
    expect(save?.input.safeParse({ summaryEnabled: false }).success).toBe(true);
    expect(save?.input.safeParse({ summaryTime: "07:30" }).success).toBe(true);
    expect(save?.input.safeParse({ summaryTime: "7pm" }).success).toBe(false);
    expect(save?.input.safeParse({ summaryTime: "24:00" }).success).toBe(false);
  });
});
