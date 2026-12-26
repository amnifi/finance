import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dismissFailedMail,
  readMail,
  retryFailedMail,
} from "@/app/app/finance/automation/actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import { financeEmailImports, financeMailboxes } from "@/lib/db/schema/finance";
import { GmailApiError, getGmailMessage } from "@/lib/google/gmail";
import { newFinanceEmailImportId, newFinanceMailboxId } from "@/lib/ids";
import { aiExtractTransactions } from "./ai";
import { runTool } from "./assistant-tools";
import { listFailedMail } from "./mail-queries";

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./ai", async (original) => ({
  ...(await original<typeof import("./ai")>()),
  aiExtractTransactions: vi.fn(),
}));
vi.mock("./mailboxes", async (original) => ({
  ...(await original<typeof import("./mailboxes")>()),
  mailboxAccessToken: async () => "token",
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  getGmailMessage: vi.fn(),
}));

type Person = Parameters<typeof actAs>[0];

async function seed() {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  const mailboxId = newFinanceMailboxId();
  await db.insert(financeMailboxes).values({
    id: mailboxId,
    userId: id,
    email: `${id}@example.com`,
    refreshTokenEncrypted: "x",
    scope: "x",
  });
  return { person: person as Person, mailboxId };
}

async function fail(
  owner: string,
  mailboxId: string | null,
  extra: Partial<typeof financeEmailImports.$inferInsert> = {},
) {
  const id = newFinanceEmailImportId();
  await db.insert(financeEmailImports).values({
    id,
    userId: owner,
    mailboxId,
    gmailMessageId: `gm_${id}`,
    subject: "Payment received",
    receivedAt: new Date(),
    status: "failed",
    error: "No amount was found.",
    ...extra,
  });
  return id;
}

const listed = async (owner: string) =>
  (await listFailedMail(owner)).map((m) => m.id);

beforeEach(() => {
  vi.mocked(getGmailMessage)
    .mockReset()
    .mockImplementation(
      async (_token, id) =>
        ({
          id,
          threadId: id,
          messageIdHeader: `<${id}@example.com>`,
          from: "Bank <alerts@bank.example>",
          to: "",
          subject: "Payment received",
          date: new Date().toISOString(),
          snippet: "",
          text: "Hello",
          html: null,
          attachments: [],
        }) as unknown as Awaited<ReturnType<typeof getGmailMessage>>,
    );
  // No answer for the email reads as "the model skipped it": a failure.
  vi.mocked(aiExtractTransactions).mockReset().mockResolvedValue(new Map());
});

describe("failed mail", () => {
  it("lists only the owner's recent, unresolved failures", async () => {
    const { person, mailboxId } = await seed();
    const other = await seed();
    const kept = await fail(person.id, mailboxId);
    await fail(person.id, mailboxId, { status: "skipped" });
    await fail(person.id, mailboxId, { dismissedAt: new Date() });
    await fail(person.id, mailboxId, {
      createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000),
    });
    await fail(other.person.id, other.mailboxId);
    expect(await listed(person.id)).toEqual([kept]);
  });

  it("dismisses and restores through the tools, with an audit entry", async () => {
    const { person, mailboxId } = await seed();
    const id = await fail(person.id, mailboxId);
    const call = (input: Record<string, unknown>) =>
      actAs(person, () =>
        runTool("dismiss_failed_mail", input, { ownerId: person.id }),
      );
    expect((await call({ ids: [id] })).error).toBe(false);
    expect(await listed(person.id)).toEqual([]);
    const entries = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, id));
    expect(entries).toMatchObject([
      { action: "finance.mail.dismissed", actorId: person.id },
    ]);
    expect((await call({ ids: [id], restore: true })).error).toBe(false);
    expect(await listed(person.id)).toEqual([id]);
  });

  it("never touches another owner's email", async () => {
    const { person } = await seed();
    const other = await seed();
    const id = await fail(other.person.id, other.mailboxId);
    const results = await actAs(person, async () => [
      await dismissFailedMail({ ids: [id] }),
      await retryFailedMail(id),
    ]);
    expect(results.map((r) => r.ok)).toEqual([false, false]);
    expect(await listed(other.person.id)).toEqual([id]);
    expect(getGmailMessage).not.toHaveBeenCalled();
  });

  it("keeps an email that fails again, with the new reason", async () => {
    const { person, mailboxId } = await seed();
    const id = await fail(person.id, mailboxId);
    const result = await actAs(person, () => retryFailedMail(id));
    expect(result).toMatchObject({ ok: true, data: { status: "failed" } });
    const [row] = await listFailedMail(person.id);
    expect(row.id).toBe(id);
    expect(row.error).not.toBe("No amount was found.");
  });

  it("clears an email that has nothing to import after all", async () => {
    const { person, mailboxId } = await seed();
    const id = await fail(person.id, mailboxId);
    vi.mocked(aiExtractTransactions).mockResolvedValue(
      new Map([[`gm_${id}`, { transaction: false }]]) as Awaited<
        ReturnType<typeof aiExtractTransactions>
      >,
    );
    const result = await actAs(person, () => retryFailedMail(id));
    expect(result).toMatchObject({ ok: true, data: { status: "skipped" } });
    expect(await listed(person.id)).toEqual([]);
  });

  it("says when the email or its account is gone", async () => {
    const { person, mailboxId } = await seed();
    vi.mocked(getGmailMessage).mockRejectedValue(
      new GmailApiError("Not found", 404),
    );
    const deleted = await fail(person.id, mailboxId);
    const orphan = await fail(person.id, null);
    const results = await actAs(person, async () => [
      await retryFailedMail(deleted),
      await retryFailedMail(orphan),
    ]);
    expect(results).toEqual([
      { ok: false, error: expect.stringContaining("no longer in Gmail") },
      { ok: false, error: expect.stringContaining("was removed") },
    ]);
  });
});

describe("reading one email", () => {
  it("keeps what fetches an attachment on the server", async () => {
    const { person, mailboxId } = await seed();
    vi.mocked(getGmailMessage).mockResolvedValue({
      attachments: [
        {
          filename: "statement.pdf",
          mimeType: "application/pdf",
          size: 2048,
          partId: "1",
          attachmentId: "att-1",
        },
      ],
    } as Awaited<ReturnType<typeof getGmailMessage>>);
    const result = await actAs(person, () =>
      readMail({ mailboxId, messageId: "m1" }),
    );
    expect(result.ok && result.data?.attachments).toStrictEqual([
      { filename: "statement.pdf", mimeType: "application/pdf", size: 2048 },
    ]);
  });
});
