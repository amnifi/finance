import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  setMailQueryAutomation,
  suggestMailQuery,
} from "@/app/app/finance/automation/actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { user } from "@/lib/db/schema/auth";
import { financeMailQueries } from "@/lib/db/schema/finance";
import { aiBuildMailQuery } from "./ai";
import { AI_LIMITS, aiLimitReached } from "./ai-limit";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./ai", async (original) => ({
  ...(await original<typeof import("./ai")>()),
  aiBuildMailQuery: vi.fn(),
}));

async function seedPerson() {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  return person;
}

/** What turning on "confirm without review" answers for a rule. */
async function autoConfirm(field: string, value: string) {
  const person = await seedPerson();
  const id = randomUUID();
  await db.insert(financeMailQueries).values({
    id,
    userId: person.id,
    name: "Alerts",
    conditions: { combinator: "and", conditions: [{ field, value }] },
    gmailQuery: "x",
  });
  const result = await actAs(person as Parameters<typeof actAs>[0], () =>
    setMailQueryAutomation({ id, autoImport: false, autoConfirm: true }),
  );
  const on = await actAs(person as Parameters<typeof actAs>[0], () =>
    setMailQueryAutomation({ id, autoImport: true, autoConfirm: true }),
  );
  const [row] = await db
    .select()
    .from(financeMailQueries)
    .where(eq(financeMailQueries.id, id));
  return { off: result.ok, on: on.ok, saved: row.autoConfirm };
}

describe("turning on confirm without review", () => {
  it("needs a rule that names a sender", async () => {
    expect(await autoConfirm("subject", "debited")).toEqual({
      off: true,
      on: false,
      saved: false,
    });
  });

  it("works for one that does", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await autoConfirm("from", "bank.example")).toEqual({
      off: true,
      on: true,
      saved: true,
    });
  });
});

describe("asking the AI model for a query", () => {
  it("stops at the hour's limit", async () => {
    const person = await seedPerson();
    for (let i = 0; i < AI_LIMITS.action; i++) {
      await aiLimitReached("action", person.id);
    }
    const result = await actAs(person as Parameters<typeof actAs>[0], () =>
      suggestMailQuery({ prompt: "bank alerts", current: null }),
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Try again in/),
    });
    expect(aiBuildMailQuery).not.toHaveBeenCalled();
  });
});
