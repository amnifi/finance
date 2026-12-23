import { describe, expect, it } from "vitest";
import { parsePushBody } from "./mail-push";

const envelope = (inner: unknown) => ({
  message: {
    data: Buffer.from(JSON.stringify(inner)).toString("base64"),
    messageId: "1",
  },
  subscription: "projects/p/subscriptions/s",
});

describe("parsePushBody", () => {
  it("reads the mailbox address out of the Pub/Sub envelope", () => {
    expect(
      parsePushBody(
        envelope({ emailAddress: " Owner@Gmail.com ", historyId: 9876 }),
      ),
    ).toEqual({ emailAddress: "owner@gmail.com" });
  });

  it("rejects anything that is not a Gmail notification", () => {
    expect(parsePushBody(null)).toBeNull();
    expect(parsePushBody({})).toBeNull();
    expect(parsePushBody({ message: { data: 42 } })).toBeNull();
    expect(parsePushBody({ message: { data: "not base64 json" } })).toBeNull();
    expect(parsePushBody(envelope({ historyId: 1 }))).toBeNull();
    expect(parsePushBody(envelope({ emailAddress: "nobody" }))).toBeNull();
  });
});
