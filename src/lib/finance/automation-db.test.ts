import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import { financeMailboxes, financeTransactions } from "@/lib/db/schema/finance";
import { enqueueMailSync } from "./mail-queue";

// Test the real MCP transport, registration, scopes and actions with a fixture caller.
const identity = vi.hoisted(() => ({
  sub: "",
  scope: "finance:read finance:write",
}));
vi.mock("@better-auth/mcp", () => ({
  requireMcpAuth:
    (
      _auth: unknown,
      handle: (request: Request, claims: unknown) => Promise<Response>,
    ) =>
    (request: Request) =>
      handle(request, identity),
}));
vi.mock("@/lib/auth", () => ({
  auth: {},
  mcpResource: "http://localhost:3000/api/mcp",
}));
vi.mock("@/lib/mcp-grant", () => ({ mcpGrantIsCurrent: async () => true }));
vi.mock("./mail-queue", async (original) => ({
  ...(await original<typeof import("./mail-queue")>()),
  enqueueMailSync: vi.fn(),
}));

async function rpc(method: string, params: Record<string, unknown> = {}) {
  const response = await POST(
    new Request("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  const body = await response.text();
  expect(response.status, body.slice(0, 350)).toBe(200);
  const payload = JSON.parse(
    body
      .split("\n")
      .find((s) => s.startsWith("data:"))
      ?.slice(5) ?? body,
  );
  expect(payload.error).toBeUndefined();
  return payload.result;
}
it("lists automation tools, reads only the caller's imports and audits their manual sync", async () => {
  const owner = randomUUID(),
    other = randomUUID();
  identity.sub = owner;
  for (const id of [owner, other]) {
    await db
      .insert(user)
      .values({ id, name: "Fixture", email: `${id}@example.com` });
    await db.insert(appAccess).values({ userId: id, app: "finance" });
    await db.insert(financeMailboxes).values({
      id,
      userId: id,
      email: `${id}@example.com`,
      scope: "x",
      refreshTokenEncrypted: "fixture",
    });
    for (const source of ["gmail", "statement", "manual"] as const)
      await db.insert(financeTransactions).values({
        id: randomUUID(),
        userId: id,
        direction: "debit",
        amount: 12345,
        occurredAt: new Date(),
        description: "Test",
        status: "needs_review",
        source,
      });
  }
  const { tools } = await rpc("tools/list");
  expect(tools).toContainEqual(
    expect.objectContaining({
      name: "fix_statement_entry",
      annotations: expect.objectContaining({
        readOnlyHint: false,
        destructiveHint: true,
      }),
      inputSchema: expect.objectContaining({
        properties: expect.objectContaining({
          action: expect.objectContaining({
            enum: expect.arrayContaining(["merge_fuel"]),
          }),
        }),
      }),
    }),
  );
  for (const [name, readOnlyHint] of Object.entries({
    get_automation_summary: true,
    get_statement_coverage: true,
    get_statement: true,
    discover_bank_mail: false,
    save_mail_query: false,
    check_mail_now: false,
    remove_mailbox: false,
    delete_mail_query: false,
  })) {
    expect(tools).toContainEqual(
      expect.objectContaining({
        name,
        annotations: expect.objectContaining({ readOnlyHint }),
      }),
    );
  }
  const call = (name: string) => rpc("tools/call", { name, arguments: {} });
  const summary = await call("get_automation_summary");
  expect(JSON.parse(summary.content[0].text)).toMatchObject({
    imports: { review: 1, confirmed: 0 },
    statements: { total: 0, reconciled: 0 },
  });
  expect((await call("check_mail_now")).isError).toBe(false);
  expect(enqueueMailSync).toHaveBeenCalledWith([owner], "manual");
  expect(await db.select().from(auditLogs)).toContainEqual(
    expect.objectContaining({
      action: "finance.mail.check_requested",
      actorId: owner,
      userId: owner,
    }),
  );
});
