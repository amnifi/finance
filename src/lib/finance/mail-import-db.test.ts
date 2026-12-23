import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { financeEmailImports } from "@/lib/db/schema/finance";
import { newFinanceEmailImportId } from "@/lib/ids";

async function seedUser() {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` });
  return id;
}

function importRow(
  userId: string,
  gmailMessageId: string,
  header: string | null,
) {
  return {
    id: newFinanceEmailImportId(),
    userId,
    gmailMessageId,
    messageIdHeader: header,
    receivedAt: new Date("2026-10-01T10:00:00Z"),
    status: "imported" as const,
  };
}

/**
 * The once-per-email rule rests on the database, not on the importer's
 * check before inserting: two runs over the same alert in two mailboxes have
 * different Gmail ids, so only the Message-ID key can stop the second.
 */
describe("finance_email_imports uniqueness", () => {
  it("records one Message-ID once per owner across mailboxes", async () => {
    const owner = await seedUser();
    const header = "<alert-1@hdfcbank.net>";
    await db
      .insert(financeEmailImports)
      .values(importRow(owner, "gmail-a", header));

    // What the importer's new-run insert does: the loser records nothing.
    const second = await db
      .insert(financeEmailImports)
      .values(importRow(owner, "gmail-b", header))
      .onConflictDoNothing()
      .returning({ id: financeEmailImports.id });
    expect(second).toEqual([]);

    // And a write that ignores the conflict is refused outright.
    await expect(
      db
        .insert(financeEmailImports)
        .values(importRow(owner, "gmail-c", header)),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
  });

  it("keeps owners apart and allows emails without a Message-ID", async () => {
    const [a, b] = [await seedUser(), await seedUser()];
    const header = "<shared@bank.example>";
    await db.insert(financeEmailImports).values(importRow(a, "g1", header));
    await db.insert(financeEmailImports).values(importRow(b, "g1", header));
    await db.insert(financeEmailImports).values(importRow(a, "g2", null));
    await db.insert(financeEmailImports).values(importRow(a, "g3", null));
  });
});
