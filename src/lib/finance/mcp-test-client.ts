import { expect, vi } from "vitest";
import { POST } from "@/app/api/mcp/route";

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
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
export async function rpc(
  method: string,
  params: Record<string, unknown> = {},
) {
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
export { identity };
