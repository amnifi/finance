import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  chatTitle,
  createChat,
  deleteChat,
  listChats,
  loadChat,
  saveChat,
} from "./assistant-chats";

async function seedUser() {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` });
  return id;
}

describe("chatTitle", () => {
  it("names a chat after its first message, cut at a word", () => {
    expect(chatTitle("  What did I\nspend?  ")).toBe("What did I spend?");
    expect(chatTitle("**Add** lunch\n- from `HDFC`")).toBe(
      "Add lunch from HDFC",
    );
    const long = chatTitle(`${"word ".repeat(30)}end`);
    expect(long.length).toBeLessThanOrEqual(80);
    expect(long.endsWith("word…")).toBe(true);
  });
});

describe("assistant chats", () => {
  it("keeps a chat to the person who started it", async () => {
    const owner = await seedUser();
    const teammate = await seedUser();
    const mine = { ownerId: owner, authorId: owner };
    const theirs = { ownerId: owner, authorId: teammate };

    const chat = await createChat(mine, "Hello");
    expect(await loadChat(mine, chat.id)).not.toBeNull();
    expect(await loadChat(theirs, chat.id)).toBeNull();
    expect((await listChats(theirs)).map((c) => c.id)).toEqual([]);
    expect(await deleteChat(theirs, chat.id)).toBe(false);
  });

  it("refuses a save from a stale version", async () => {
    const id = await seedUser();
    const owner = { ownerId: id, authorId: id };
    const chat = await createChat(owner, "Hi");
    const history = [{ role: "user" as const, text: "Hi" }];

    const next = await saveChat(owner, chat.id, chat.version, {
      history,
      pending: null,
    });
    expect(next).toBe(chat.version + 1);
    // A second tab still holding the old version writes nothing.
    expect(
      await saveChat(owner, chat.id, chat.version, {
        history: [],
        pending: null,
      }),
    ).toBeNull();
    expect((await loadChat(owner, chat.id))?.history).toEqual(history);
  });

  it("holds a chat only until the next save records the results", async () => {
    const id = await seedUser();
    const owner = { ownerId: id, authorId: id };
    const chat = await createChat(owner, "Hold");
    const until = new Date(Date.now() + 60_000);
    const claimed = await saveChat(owner, chat.id, chat.version, {
      history: [],
      pending: null,
      runningUntil: until,
    });
    expect((await loadChat(owner, chat.id))?.runningUntil?.getTime()).toBe(
      until.getTime(),
    );
    await saveChat(owner, chat.id, claimed as number, {
      history: [],
      pending: null,
    });
    expect((await loadChat(owner, chat.id))?.runningUntil).toBeNull();
  });

  it("flags chats with changes waiting for approval", async () => {
    const id = await seedUser();
    const owner = { ownerId: id, authorId: id };
    const quiet = await createChat(owner, "Quiet");
    const waiting = await createChat(owner, "Waiting");
    await saveChat(owner, waiting.id, waiting.version, {
      history: [],
      pending: [
        { id: "c1", title: "Save bank", destructive: false, details: [] },
      ],
    });
    const list = await listChats(owner);
    expect(list.find((c) => c.id === waiting.id)?.waiting).toBe(true);
    expect(list.find((c) => c.id === quiet.id)?.waiting).toBe(false);
    // Most recently touched first.
    expect(list[0].id).toBe(waiting.id);
  });
});
