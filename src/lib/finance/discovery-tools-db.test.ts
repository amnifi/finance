import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { discoverBankMail } from "@/app/app/finance/automation/discovery-actions";
import { actAs } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeMailboxes,
  financeMailQueries,
  financeStatementSources,
} from "@/lib/db/schema/finance";
import { runTool } from "./assistant-tools";
import { openPrefill, sealPrefill } from "./mail-discovery-store";
import { upsertMailbox } from "./mailboxes";

const net = vi.hoisted(() => ({
  searches: [] as string[],
  opened: [] as string[],
  chats: [] as string[],
  answer: "" as string | Error,
  limited: null as string | null,
  verified: true,
  /** What a search finds, by whether it is for statements. */
  alerts: [] as { from: string; subject: string }[],
  statements: [] as { from: string; subject: string }[],
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./ai-limit", () => ({ aiLimitReached: async () => net.limited }));
vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: async (messages: { role: string; content: string }[]) => {
    net.chats.push(messages.find((m) => m.role === "user")?.content ?? "");
    if (net.answer instanceof Error) throw net.answer;
    return net.answer;
  },
}));
vi.mock("@/lib/google/oauth", async (original) => ({
  ...(await original<typeof import("@/lib/google/oauth")>()),
  refreshGoogleAccessToken: async () => ({
    access_token: "token",
    expires_in: 3600,
  }),
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  searchGmail: async (_token: string, { query }: { query: string }) => {
    net.searches.push(query);
    const kind = query.includes("filename:pdf") ? "statements" : "alerts";
    // As Gmail would: senders left out of the search don't come back.
    const left = net[kind].filter(
      (m) => !query.includes(`-from:${m.from.match(/<(.*)>/)?.[1]}`),
    );
    return {
      messages: left.slice(0, 15).map((m, i) => ({
        id: `${kind}-${m.from}-${m.subject}-${i}`,
        date: "2026-12-01T10:00:00.000Z",
        snippet: "SNIPPET",
        ...m,
      })),
      nextPageToken: left.length > 15 ? "more" : null,
      resultSizeEstimate: left.length,
    };
  },
  getGmailMessage: async (_token: string, id: string) => {
    net.opened.push(id);
    return {
      text: "BODY",
      verifiedFrom: net.verified ? id.match(/<(.*)>/)?.[1] : null,
    };
  },
}));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const HDFC = "HDFC Bank <alerts@hdfcbank.net>";
const SHOP = "Shop <orders@shop.example.com>";

beforeEach(() => {
  Object.assign(net, {
    searches: [],
    opened: [],
    chats: [],
    answer: "{}",
    limited: null,
    verified: true,
    alerts: [
      { from: HDFC, subject: "Rs 500 debited from XX1234" },
      { from: SHOP, subject: "Payment transaction complete" },
      { from: "Friend <pal@gmail.com>", subject: "I credited you" },
    ],
    statements: [],
  });
});

async function seed(status = "active") {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  const mailbox = await upsertMailbox({
    ownerId: id,
    addedBy: id,
    email: "asha@example.org",
    refreshToken: "refresh",
    scope: "gmail",
  });
  if (status !== "active") {
    await db
      .update(financeMailboxes)
      .set({ status: "needs_reauth" })
      .where(eq(financeMailboxes.id, mailbox.id));
  }
  return { person: person as Parameters<typeof actAs>[0], mailbox };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

const look = (
  { person, mailbox }: Seeded,
  over: Partial<Parameters<typeof discoverBankMail>[0]> = {},
) =>
  actAs(person, () =>
    discoverBankMail({
      mailboxId: mailbox.id,
      goal: "alerts",
      consent: true,
      useAi: false,
      ...over,
    }),
  );

async function found(...args: Parameters<typeof look>) {
  const result = await look(...args);
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

const call = async (
  { person }: Seeded,
  name: string,
  input: Record<string, unknown>,
) => {
  return actAs(person, () => runTool(name, input, { ownerId: person.id }));
};

describe("discoverBankMail", () => {
  it.each([
    { consent: false },
    { consent: "yes" as never },
    { goal: "everything" as never },
    { mailboxId: "someone-elses" },
  ])("reads no mail with %j", async (over) => {
    expect((await look(await seed(), over)).ok).toBe(false);
    expect(net.searches).toEqual([]);
  });

  it("won't use another owner's mailbox or a disconnected one", async () => {
    const mine = await seed();
    const theirs = await seed();
    expect((await look(mine, { mailboxId: theirs.mailbox.id })).ok).toBe(false);
    expect((await look(await seed("needs_reauth"))).ok).toBe(false);
    expect(net.searches).toEqual([]);
  });

  it("asks no model unless told to, and saves nothing", async () => {
    const who = await seed();
    const data = await found(who);
    expect(net.chats).toEqual([]);
    expect(data).toMatchObject({ method: "wording", notice: null, sampled: 3 });
    expect(data.suggestions.map((s) => s.sender)).toEqual([
      "alerts@hdfcbank.net",
      "orders@shop.example.com",
    ]);
    expect(JSON.stringify(data)).not.toMatch(/SNIPPET|BODY|gmail\.com/);
    expect(await db.select().from(financeMailQueries)).toEqual([]);
    expect(await db.select().from(financeStatementSources)).toEqual([]);
    const audits = (await db.select().from(auditLogs)).filter(
      (a) => a.action === "finance.mail.discovered",
    );
    expect(audits).toHaveLength(1);
  });

  it("sends the model masked subjects only, and takes its pick", async () => {
    net.answer = JSON.stringify({
      senders: [{ id: "alerts-1", bank: "HDFC Bank", phrases: ["debited"] }],
    });
    const who = await seed();
    const data = await found(who, { useAi: true });
    expect(net.chats).toHaveLength(1);
    expect(net.chats[0]).toContain("debited from");
    expect(net.chats[0]).not.toMatch(/500|1234|SNIPPET|BODY|gmail\.com|asha/i);
    expect(data).toMatchObject({ method: "ai", notice: null, leftOut: 1 });
    expect(data.suggestions).toHaveLength(1);
    const [suggestion] = data.suggestions;
    expect(suggestion).toMatchObject({
      name: "HDFC Bank alerts",
      verified: true,
    });
    expect(
      openPrefill(who.person.id, "alerts", suggestion.prefill),
    ).toMatchObject({
      name: "HDFC Bank alerts",
      conditions: suggestion.conditions,
    });
  });

  it.each([
    [new AiUnavailableError("No AI model is set up."), "No AI model"],
    [new Error("boom"), "couldn’t be asked"],
    ["not json", "couldn’t be used"],
    ['{"senders":[]}', "recognised no bank"],
  ])("falls back to wording and says why: %s", async (answer, why) => {
    net.answer = answer;
    const data = await found(await seed(), { useAi: true });
    expect(data.method).toBe("wording");
    expect(data.notice).toContain(why);
    expect(data.suggestions.length).toBeGreaterThan(0);
  });

  it("doesn't ask the model past the hourly limit", async () => {
    net.limited = "Limit used up.";
    const data = await found(await seed(), { useAi: true });
    expect(net.chats).toEqual([]);
    expect(data.notice).toBe("Limit used up.");
  });

  it("looks past a busy sender, within its bounds", async () => {
    net.alerts = [
      ...Array.from({ length: 40 }, (_, i) => ({
        from: HDFC,
        subject: `Rs ${i} debited`,
      })),
      { from: "ICICI <a@icicibank.com>", subject: "Rs 1 debited" },
    ];
    const data = await found(await seed());
    expect(data.suggestions.map((s) => s.sender)).toContain("a@icicibank.com");
    expect(net.searches.length).toBeLessThanOrEqual(3);
    expect(net.opened).toHaveLength(2);
  });

  it("flags a sender Gmail did not verify", async () => {
    net.verified = false;
    const data = await found(await seed());
    expect(data.suggestions[0].verified).toBe(false);
  });
});

describe("sealed suggestions", () => {
  it("open only for their owner and kind", async () => {
    const token = sealPrefill("owner", {
      kind: "alerts",
      name: "HDFC Bank alerts",
      sender: "alerts@hdfcbank.net",
      phrases: [],
      accountId: null,
    });
    expect(token).toMatch(/^[\w-]+$/);
    expect(openPrefill("owner", "alerts", token)).not.toBeNull();
    expect(openPrefill("other", "alerts", token)).toBeNull();
    expect(openPrefill("owner", "statements", token)).toBeNull();
    for (const bad of [
      undefined,
      "",
      "abc",
      ["a"],
      `${token.slice(0, -4)}AAAA`,
    ]) {
      expect(openPrefill("owner", "alerts", bad)).toBeNull();
    }
  });
});

describe("discovery tools", () => {
  it("needs the owner's agreement", async () => {
    const who = await seed();
    const answer = await call(who, "discover_bank_mail", { goal: "alerts" });
    expect(answer.error).toBe(true);
    expect(net.searches).toEqual([]);
  });

  it("gives conditions save_mail_query takes, then says they're covered", async () => {
    const who = await seed();
    const input = { goal: "alerts", ownerAgreed: true };
    const first = await call(who, "discover_bank_mail", input);
    expect(first.error).toBe(false);
    expect(first.content).not.toMatch(/500|1234/);
    const [suggestion] = JSON.parse(first.content).suggestions;
    expect(suggestion.coveredBy).toBeNull();

    const saved = await call(who, "save_mail_query", {
      name: suggestion.name,
      conditions: suggestion.conditions,
    });
    expect(saved.error).toBe(false);
    const [row] = await db.select().from(financeMailQueries);
    expect(row).toMatchObject({
      userId: who.person.id,
      gmailQuery: "from:alerts@hdfcbank.net subject:debited",
      autoImport: false,
      autoConfirm: false,
    });
    const again = await call(who, "discover_bank_mail", input);
    expect(JSON.parse(again.content).suggestions[0].coveredBy).toBe(
      suggestion.name,
    );
  });

  it("changes only the fields passed, and refuses what Gmail can't use", async () => {
    const who = await seed();
    const from = { field: "from", value: "hdfcbank.net" };
    await call(who, "save_mail_query", {
      name: "Old",
      conditions: { combinator: "and", conditions: [from] },
    });
    const [{ id, gmailQuery }] = await db.select().from(financeMailQueries);
    expect(
      (await call(who, "save_mail_query", { id, name: "New" })).error,
    ).toBe(false);
    const bad = await call(who, "save_mail_query", {
      id,
      conditions: {
        combinator: "and",
        conditions: [from, { field: "after", value: "yesterday" }],
      },
    });
    expect(bad.error).toBe(true);
    await db
      .update(financeMailQueries)
      .set({ autoImport: true, autoConfirm: true });
    for (const condition of [
      { field: "subject", value: "Debit" },
      { field: "from", value: "a".repeat(301) },
    ]) {
      expect(
        (
          await call(who, "save_mail_query", {
            id,
            conditions: { combinator: "and", conditions: [condition] },
          })
        ).error,
      ).toBe(true);
    }
    const listed = await call(who, "list_mail_queries", {});
    expect(
      JSON.parse(listed.content)[0].conditions.conditions[0],
    ).toMatchObject(from);
    const [row] = await db.select().from(financeMailQueries);
    expect(row).toMatchObject({ name: "New", gmailQuery });

    const stranger = await seed();
    const foreign = await call(stranger, "save_mail_query", { id, name: "X" });
    expect(foreign.error).toBe(true);
  });
});
