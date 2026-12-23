import { inArray } from "drizzle-orm";
import { requireUser } from "@/lib/actions";
import type { AgentToolSpec } from "@/lib/ai/agent";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import type { PendingDetail } from "@/lib/finance/assistant-pending";
import {
  describeCall,
  executeTool,
  FINANCE_TOOLS,
  type FinanceTool,
  findTool,
  labelFor,
  runTool,
  specOf,
  type ToolContext,
  toolSpecs,
} from "@/lib/finance/assistant-tools";
import { getFamilyFor } from "./access";
import { roleAtLeast } from "./limits";
import {
  listAllFamilies,
  listFamilyInvitations,
  listMyInvitations,
} from "./service";
import {
  listMyPendingSpends,
  listSpendableAccounts,
  listSpendsAwaitingMe,
} from "./spend-service";
import { FAMILY_TOOLS, type FamilyTool, findFamilyTool } from "./tools";

/**
 * The in-app assistant's view of every tool: Finance's and the family's, with
 * site-admin tools offered only to site admins. The MCP route registers the
 * same two lists itself.
 */

export function findAnyTool(name: string): FinanceTool | undefined {
  return findFamilyTool(name) ?? findTool(name);
}

/** Tools the model is told about; admin tools only for a site admin. */
export function assistantToolSpecs(ctx: ToolContext): AgentToolSpec[] {
  return [
    ...toolSpecs(),
    ...FAMILY_TOOLS.filter((t) => ctx.siteAdmin || !t.admin).map(specOf),
  ];
}

export async function runAssistantTool(
  name: string,
  input: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ content: string; error: boolean }> {
  const family = findFamilyTool(name);
  if (!family) return runTool(name, input, ctx);
  if (family.admin && !ctx.siteAdmin) {
    return { content: `There is no tool called ${name}.`, error: true };
  }
  return executeTool(family, input, ctx);
}

/** Whether a call is one of the family tools. */
export function isFamilyCall(name: string): boolean {
  return findFamilyTool(name) !== undefined;
}

type Names = Map<string, string>;

function inRupees(value: number) {
  return `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

/** Names for the ids a family call mentions, looked up only as needed. A
 * lookup that fails leaves the raw id on the card rather than no card. */
async function namesFor(
  tool: FamilyTool,
  input: Record<string, unknown>,
): Promise<Names> {
  const names: Names = new Map();
  const has = (key: string) => typeof input[key] === "string";
  const caller = await requireUser();
  const attempt = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (error) {
      console.error("family approval card lookup failed", error);
    }
  };

  if (tool.admin) {
    await attempt(async () => {
      const all = await listAllFamilies();
      if (!all.ok) return;
      for (const family of all.data) {
        names.set(family.familyId, family.name);
        for (const m of family.members) names.set(m.userId, m.name);
      }
    });
    if (has("userId")) {
      await attempt(async () => {
        const rows = await db
          .select({ id: user.id, name: user.name })
          .from(user)
          .where(inArray(user.id, [input.userId as string]));
        for (const row of rows) names.set(row.id, row.name);
      });
    }
    return names;
  }

  if (has("memberId")) {
    await attempt(async () => {
      for (const m of (await getFamilyFor(caller.id))?.members ?? []) {
        names.set(m.userId, m.name);
      }
    });
  }
  if (has("invitationId")) {
    await attempt(async () => {
      for (const i of await listMyInvitations(caller)) {
        names.set(i.id, `${i.familyName} (as ${i.role})`);
      }
      const family = await getFamilyFor(caller.id);
      if (family && roleAtLeast(family.role, "admin")) {
        const sent = await listFamilyInvitations(caller);
        if (sent.ok) {
          for (const i of sent.data) names.set(i.id, `${i.email} (${i.role})`);
        }
      }
    });
  }
  if (tool.name.endsWith("_spend") && has("id")) {
    await attempt(async () => {
      const [mine, waiting] = await Promise.all([
        listMyPendingSpends(caller),
        listSpendsAwaitingMe(caller),
      ]);
      for (const answer of [mine, waiting]) {
        if (!answer.ok) continue;
        for (const s of answer.data) {
          names.set(
            s.id,
            `${s.description} · ${inRupees(s.amount)} · ${s.date} · ${s.account.name} (${s.owner.name})`,
          );
          // So an approval card that links to one names it.
          for (const d of s.possibleDuplicates ?? []) {
            names.set(
              d.id,
              `${d.description} · ${inRupees(d.amount)} · ${d.date} (already on the account)`,
            );
          }
        }
      }
    });
  }
  if (has("accountId")) {
    await attempt(async () => {
      const spendable = await listSpendableAccounts(caller);
      if (!spendable.ok) return;
      for (const a of spendable.data) {
        names.set(a.id, `${a.name} (${a.owner.name})`);
      }
    });
  }
  return names;
}

/**
 * What an approval card shows for one call: its fields in words, ids swapped
 * for the names they point at and amounts in rupees.
 */
export async function describeAssistantCall(
  name: string,
  input: Record<string, unknown>,
  ownerId: string,
): Promise<{ title: string; destructive: boolean; details: PendingDetail[] }> {
  const family = findFamilyTool(name);
  if (!family) return describeCall(name, input, ownerId);
  const names = await namesFor(family, input);
  const show = (key: string, value: unknown): string => {
    if (value === null) return "none";
    if (Array.isArray(value)) return value.map((v) => show(key, v)).join(", ");
    if (typeof value === "string" && (key === "id" || /Id$/.test(key))) {
      return names.get(value) ?? value;
    }
    if (typeof value === "number" && /amount/i.test(key)) {
      return inRupees(value);
    }
    if (typeof value === "boolean") return value ? "yes" : "no";
    return String(value);
  };
  return {
    title: family.title,
    destructive: family.destructive ?? false,
    details: Object.entries(input)
      .filter(([key, value]) => value !== undefined && key !== "version")
      .map(([key, value]) => ({
        label: labelFor(key),
        value: show(key, value),
      })),
  };
}

export { FAMILY_TOOLS, FINANCE_TOOLS };
