import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import { financeTransactions } from "@/lib/db/schema/finance";
import { identity, rpc } from "./mcp-test-client";

it("returns confirmed rupees through today and audits the caller's subscription decisions over MCP", async () => {
  const id = randomUUID();
  identity.sub = id;
  await db
    .insert(user)
    .values({ id, name: "Fixture", email: `${id}@example.com` });
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  for (const days of [15, 8, 1, -6]) {
    await db.insert(financeTransactions).values({
      id: randomUUID(),
      userId: id,
      direction: "debit",
      amount: 12345,
      occurredAt: new Date(Date.now() - days * 86400000),
      description: "Weekly coffee",
      counterparty: "Weekly coffee",
      status: "confirmed",
      source: "manual",
    });
  }
  const { tools } = await rpc("tools/list");
  for (const [name, readOnlyHint] of [
    ["get_insights", true],
    ["decide_subscription", false],
  ])
    expect(tools).toContainEqual(
      expect.objectContaining({
        name,
        annotations: expect.objectContaining({
          readOnlyHint,
          ...(!readOnlyHint ? { destructiveHint: false } : {}),
        }),
      }),
    );
  const read = async (view: string) =>
    JSON.parse(
      (await rpc("tools/call", { name: "get_insights", arguments: { view } }))
        .content[0].text,
    );
  expect(await read("summary")).toMatchObject({
    spending: 370.35,
    netFlow: -370.35,
    estimatedRepeatsNext7Days: 123.45,
  });
  expect((await read("pace")).netSpendingByDay.at(-1)).toBe(370.35);
  const { merchantKey } = (await read("payments")).payments[0];
  for (const decision of ["cancel", "undo"]) {
    const answer = await rpc("tools/call", {
      name: "decide_subscription",
      arguments: { merchantKey, decision },
    });
    expect(answer.isError, answer.content[0].text).toBe(false);
    expect((await read("summary")).estimatedRepeatsNext7Days).toBe(
      decision === "cancel" ? 0 : 123.45,
    );
    expect(await db.select().from(auditLogs)).toContainEqual(
      expect.objectContaining({
        actorId: id,
        userId: id,
        action: `finance.subscription.${decision}`,
      }),
    );
  }
});
