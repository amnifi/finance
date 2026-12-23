import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AI_LIMITS, aiLimitReached } from "./ai-limit";

describe("aiLimitReached", () => {
  it("allows the hour's share, then says when to come back", async () => {
    const id = randomUUID();
    for (let i = 0; i < AI_LIMITS.action; i++) {
      expect(await aiLimitReached("action", id)).toBeNull();
    }
    expect(await aiLimitReached("action", id)).toMatch(/Try again in \d+ min/);
  });

  it("counts each person and each kind of use apart", async () => {
    const id = randomUUID();
    for (let i = 0; i <= AI_LIMITS.webSearch; i++) {
      await aiLimitReached("webSearch", id);
    }
    expect(await aiLimitReached("webSearch", id)).not.toBeNull();
    expect(await aiLimitReached("action", id)).toBeNull();
    expect(await aiLimitReached("webSearch", randomUUID())).toBeNull();
  });
});
