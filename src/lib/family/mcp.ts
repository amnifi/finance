import { type McpServer, requireScopes } from "@modelcontextprotocol/server";
import { actAs } from "@/lib/actions";
import { isSiteAdmin } from "@/lib/admin/roles";
import { executeTool } from "@/lib/finance/assistant-tools";
import {
  ADMIN_READ,
  ADMIN_WRITE,
  FAMILY_READ,
  FAMILY_WRITE,
  FINANCE_READ,
  FINANCE_WRITE,
} from "@/lib/oauth-scopes";
import { FAMILY_TOOLS, type FamilyTool } from "./tools";

type Caller = Parameters<typeof actAs>[0];

/** The scopes a client needs to see and call a tool. OAuth scopes are a
 * ceiling only: the runtime checks behind each tool always apply too. A tool
 * that touches Finance data (the Family book, shared accounts, pending
 * spends) also needs the Finance scopes, so a grant of "family" alone can't
 * reach what a person withheld from "finance". */
export function scopesFor(tool: FamilyTool): [string, ...string[]] {
  const [read, write] = tool.admin
    ? [ADMIN_READ, ADMIN_WRITE]
    : [FAMILY_READ, FAMILY_WRITE];
  const scopes = tool.write ? [read, write] : [read];
  if (tool.finance) {
    scopes.push(
      ...(tool.write ? [FINANCE_READ, FINANCE_WRITE] : [FINANCE_READ]),
    );
  }
  return scopes as [string, ...string[]];
}

/** The family tools this caller is offered: admin tools only to site admins. */
export function familyToolsFor(caller: { role?: string | null }): FamilyTool[] {
  return FAMILY_TOOLS.filter((t) => !t.admin || isSiteAdmin(caller.role));
}

/**
 * Registers the family tools on an MCP server. Every call runs inside
 * `actAs`, so the services see the token's user: Finance-backed tools check
 * the Finance app each time, admin tools re-check the site-admin role, and
 * writes are audited against the caller.
 */
export function registerFamilyTools(server: McpServer, caller: Caller) {
  for (const tool of familyToolsFor(caller)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          title: tool.title,
          readOnlyHint: !tool.write,
          destructiveHint: tool.write ? (tool.destructive ?? false) : undefined,
          openWorldHint:
            tool.name === "admin_list_ai_models" ||
            tool.name === "admin_test_ai_connection",
        },
        scopeChallenge: requireScopes(...scopesFor(tool)),
      },
      async (input) => {
        const { content, error } = await actAs(caller, () =>
          executeTool(tool, input as Record<string, unknown>, {
            ownerId: caller.id,
            siteAdmin: isSiteAdmin(caller.role),
          }),
        );
        return { content: [{ type: "text", text: content }], isError: error };
      },
    );
  }
}
