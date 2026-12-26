import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeSecrets,
  financeStatementSources,
} from "@/lib/db/schema/finance";
import { newFinanceStatementSourceId } from "@/lib/ids";
import {
  createSecret,
  deleteSecret,
  listSecrets,
  openSecret,
  updateSecret,
} from "./secrets";

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

async function seedUser(): Promise<string> {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` });
  return id;
}

let owner: string;
let stranger: string;

beforeEach(async () => {
  owner = await seedUser();
  stranger = await seedUser();
});

/** A statement source for `ownerId` that reads its PDFs with `secretId`. */
async function useSecret(ownerId: string, secretId: string, name: string) {
  await db.insert(financeStatementSources).values({
    id: newFinanceStatementSourceId(),
    userId: ownerId,
    name,
    conditions: {
      combinator: "and",
      conditions: [{ field: "from", value: "example.com" }],
    },
    secretId,
  });
}

describe("secrets", () => {
  it("stores ciphertext and opens it for its owner only", async () => {
    const { id } = await createSecret(owner, {
      name: "HDFC",
      value: " Pa ss1 ",
    });
    const [row] = await db
      .select()
      .from(financeSecrets)
      .where(eq(financeSecrets.id, id));
    expect(row.valueEncrypted).not.toContain("Pa ss1");
    expect(await openSecret(owner, id)).toBe(" Pa ss1 "); // never trimmed
    expect(await openSecret(stranger, id)).toBeNull();
    expect(JSON.stringify(await listSecrets(owner))).not.toMatch(
      /Pa ss1|valueEncrypted/,
    );
  });

  it("refuses to delete a secret in use and names the rules", async () => {
    const { id: usedId } = await createSecret(owner, {
      name: "HDFC",
      value: "pw",
    });
    await useSecret(owner, usedId, "hdfcbank.net");
    expect(await deleteSecret(owner, usedId)).toEqual({
      deleted: false,
      usedBy: ["hdfcbank.net"],
    });
    expect(await openSecret(owner, usedId)).toBe("pw");
  });

  it("names each rule once, in order, when several sources use the secret", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });
    await useSecret(owner, id, "hdfcbank.net");
    await useSecret(owner, id, "axis.example.in");
    await useSecret(owner, id, "hdfcbank.net");
    expect((await deleteSecret(owner, id)).usedBy).toEqual([
      "axis.example.in",
      "hdfcbank.net",
    ]);
  });

  it("still lets the owner's user row be deleted, cascading the secret and its source", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });
    await useSecret(owner, id, "hdfcbank.net");
    await expect(
      db.delete(user).where(eq(user.id, owner)),
    ).resolves.toBeDefined();
    expect(
      await db.select().from(financeSecrets).where(eq(financeSecrets.id, id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(financeStatementSources)
        .where(eq(financeStatementSources.userId, owner)),
    ).toHaveLength(0);
  });

  it("rejects a second secret with the same name for one owner, but not for another owner", async () => {
    await createSecret(owner, { name: "HDFC", value: "one" });
    await expect(
      createSecret(owner, { name: "HDFC", value: "two" }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
    await expect(
      createSecret(stranger, { name: "HDFC", value: "three" }),
    ).resolves.toEqual({ id: expect.any(String) });
  });

  it("keeps the old value openable when only the name changes", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });
    expect(await updateSecret(owner, id, { name: "HDFC card" })).toBe(true);
    expect(await openSecret(owner, id)).toBe("pw");
    expect((await listSecrets(owner))[0].name).toBe("HDFC card");
  });

  it("keeps the name when only the value changes", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "old" });
    expect(await updateSecret(owner, id, { value: "new" })).toBe(true);
    expect(await openSecret(owner, id)).toBe("new");
    expect((await listSecrets(owner))[0].name).toBe("HDFC");
  });

  it("changes nothing and reports false when another owner updates or deletes", async () => {
    // No source uses this secret, so only the owner filter stops the delete.
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });

    expect(
      await updateSecret(stranger, id, { name: "Hijacked", value: "x" }),
    ).toBe(false);
    expect(await deleteSecret(stranger, id)).toEqual({
      deleted: false,
      usedBy: [],
    });

    expect(await openSecret(owner, id)).toBe("pw");
    expect((await listSecrets(owner))[0].name).toBe("HDFC");
  });

  it("sets lastUsedAt when the secret is opened", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });
    expect((await listSecrets(owner))[0].lastUsedAt).toBeNull();
    await openSecret(owner, id);
    expect((await listSecrets(owner))[0].lastUsedAt).toBeInstanceOf(Date);
  });

  it("returns null, not a throw, when the stored ciphertext is corrupt", async () => {
    const { id } = await createSecret(owner, { name: "HDFC", value: "pw" });
    await db
      .update(financeSecrets)
      .set({ valueEncrypted: "bm9wZQ==" })
      .where(eq(financeSecrets.id, id));
    expect(await openSecret(owner, id)).toBeNull();
  });
});
