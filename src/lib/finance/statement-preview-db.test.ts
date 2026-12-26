import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceStatementStatus,
  financeMailboxes,
  financeStatementSources,
  financeStatements,
} from "@/lib/db/schema/finance";
import {
  GmailApiError,
  getGmailAttachment,
  getGmailMessage,
} from "@/lib/google/gmail";
import { newFinanceStatementId, newFinanceStatementSourceId } from "@/lib/ids";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { createSecret } from "./secrets";
import { statementPage } from "./statement-preview";

vi.mock("./mailboxes", async (original) => ({
  ...(await original<typeof import("./mailboxes")>()),
  mailboxAccessToken: vi.fn(),
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  getGmailMessage: vi.fn(),
  getGmailAttachment: vi.fn(),
}));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const SENDER = "statements@bank.example";
const file = () =>
  new Uint8Array(
    readFileSync(
      new URL(
        "../../../test/fixtures/statements/bank-aes256.pdf",
        import.meta.url,
      ),
    ),
  );
const message = (extra: object = {}) =>
  ({
    id: "m1",
    verifiedFrom: SENDER,
    attachments: [
      {
        filename: "statement.pdf",
        mimeType: "application/pdf",
        size: 4_000,
        partId: "1",
        attachmentId: "a1",
      },
    ],
    ...extra,
  }) as unknown as Awaited<ReturnType<typeof getGmailMessage>>;

beforeEach(() => {
  vi.mocked(mailboxAccessToken).mockReset().mockResolvedValue("token");
  vi.mocked(getGmailMessage).mockReset().mockResolvedValue(message());
  vi.mocked(getGmailAttachment)
    .mockReset()
    .mockImplementation(async () => file());
});

async function seed(
  status: FinanceStatementStatus = "not_balanced",
  password: string | null = "SAMP0101",
) {
  const owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Asha", email: `${owner}@example.com` });
  const mailboxId = randomUUID();
  await db.insert(financeMailboxes).values({
    id: mailboxId,
    userId: owner,
    email: `${mailboxId}@example.com`,
    refreshTokenEncrypted: "x",
    scope: "x",
  });
  const secretId = password
    ? (await createSecret(owner, { name: "Bank", value: password })).id
    : null;
  const sourceId = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id: sourceId,
    userId: owner,
    name: SENDER,
    conditions: {
      combinator: "and",
      conditions: [{ field: "from", value: SENDER }],
    },
    secretId,
  });
  const id = newFinanceStatementId();
  await db.insert(financeStatements).values({
    id,
    userId: owner,
    sourceId,
    mailboxId,
    gmailMessageId: "m1",
    partId: "1",
    fileName: "statement.pdf",
    receivedAt: new Date("2026-12-20T06:00:00Z"),
    status,
    error: "As it was.",
  });
  return { owner, id, sourceId };
}
const rowOf = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatements)
      .where(eq(financeStatements.id, id))
  )[0];

describe("statementPage", () => {
  it.each(["not_balanced", "checked"] as const)(
    "draws a page of a statement that is %s and leaves it as it was",
    async (status) => {
      const { owner, id } = await seed(status);
      const before = await rowOf(id);
      const page = await statementPage(owner, id, 1);
      if (!page.ok) throw new Error(page.error);
      expect(Buffer.from(page.png.slice(1, 4)).toString()).toBe("PNG");
      expect(page.pages).toBeGreaterThan(0);
      expect(await rowOf(id)).toEqual(before);
    },
  );

  it("shows nobody else's statement, and no duplicate", async () => {
    const mine = await seed();
    const other = await seed();
    const copy = await seed("duplicate");
    for (const [owner, id] of [
      [other.owner, mine.id],
      [copy.owner, copy.id],
    ]) {
      expect(await statementPage(owner, id, 1)).toMatchObject({
        ok: false,
        status: 404,
      });
    }
    expect(mailboxAccessToken).not.toHaveBeenCalled();
  });

  it("doesn't fetch a file Gmail can't tie to the sender", async () => {
    const { owner, id } = await seed();
    for (const verifiedFrom of [null, "someone@else.example"]) {
      vi.mocked(getGmailMessage).mockResolvedValue(message({ verifiedFrom }));
      expect(await statementPage(owner, id, 1)).toMatchObject({
        ok: false,
        status: 409,
        error: expect.stringMatching(/couldn't verify/),
      });
    }
    expect(getGmailAttachment).not.toHaveBeenCalled();
  });

  it.each([
    [null, /needs a password/],
    ["WRONG", /didn't open/],
  ])(
    "says what is wrong with the password %s, not the value",
    async (value, words) => {
      const { owner, id } = await seed("needs_password", value);
      const page = await statementPage(owner, id, 1);
      expect(page).toMatchObject({
        ok: false,
        status: 409,
        error: expect.stringMatching(words),
      });
      expect(JSON.stringify(page)).not.toContain("WRONG");
    },
  );

  it("says why when the sender was removed or Gmail refuses", async () => {
    const { owner, id, sourceId } = await seed();
    vi.mocked(mailboxAccessToken).mockRejectedValueOnce(
      new MailboxNeedsReauthError("x"),
    );
    expect(await statementPage(owner, id, 1)).toMatchObject({
      error: expect.stringMatching(/^Reconnect the Gmail account/),
    });
    vi.mocked(getGmailMessage).mockRejectedValueOnce(
      new GmailApiError("secret detail", 404),
    );
    expect(await statementPage(owner, id, 1)).toMatchObject({
      error: "This email is no longer in the Gmail account.",
    });
    vi.mocked(getGmailMessage).mockRejectedValueOnce(new Error("secret"));
    expect(await statementPage(owner, id, 1)).toEqual({
      ok: false,
      status: 502,
      error: "The PDF couldn't be loaded. Try again.",
    });
    await db
      .delete(financeStatementSources)
      .where(eq(financeStatementSources.id, sourceId));
    expect(await statementPage(owner, id, 1)).toMatchObject({ status: 409 });
  });

  it("says when there is no such page", async () => {
    const { owner, id } = await seed();
    expect(await statementPage(owner, id, 99)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("runs two at once, queues a few and turns the rest away", async () => {
    const { owner, id } = await seed();
    let open = 0;
    let most = 0;
    vi.mocked(getGmailAttachment).mockImplementation(async () => {
      most = Math.max(most, ++open);
      await new Promise((done) => setTimeout(done, 20));
      open--;
      return file();
    });
    const all = await Promise.all(
      Array.from({ length: 12 }, () => statementPage(owner, id, 1)),
    );
    expect(most).toBe(2);
    expect(all.filter((p) => p.ok)).toHaveLength(8);
    expect(all.filter((p) => !p.ok && p.status === 429)).toHaveLength(4);
    expect(await statementPage(owner, id, 1)).toMatchObject({ ok: true });
  });
});
