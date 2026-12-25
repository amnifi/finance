import { afterEach, describe, expect, it, vi } from "vitest";
import { GmailApiError, getGmailAttachment, getGmailMessage } from "./gmail";

function respond(body: unknown, status = 200) {
  const fetchMock = vi.fn(async (_url: string) =>
    Response.json(body, { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("getGmailAttachment", () => {
  it("decodes base64url bytes", async () => {
    // These encode to "-_8A", which plain base64 would write as "+/8A".
    respond({ size: 3, data: "-_8A" });
    const bytes = await getGmailAttachment("token", "m1", "a1");
    expect(Array.from(bytes)).toEqual([0xfb, 0xff, 0x00]);
  });

  it("encodes both ids in the URL", async () => {
    const fetchMock = respond({ data: "AA" });
    await getGmailAttachment("token", "m/1", "a?2");
    expect(fetchMock.mock.calls[0][0]).toContain(
      "/messages/m%2F1/attachments/a%3F2",
    );
  });

  it("throws rather than hand back nothing when there is no data", async () => {
    respond({ size: 3 });
    await expect(
      getGmailAttachment("token", "m1", "a1"),
    ).rejects.toBeInstanceOf(GmailApiError);
  });

  it("throws GmailApiError when Gmail has no such attachment", async () => {
    respond({ error: { message: "Not Found" } }, 404);
    const failure = getGmailAttachment("token", "m1", "gone");
    await expect(failure).rejects.toBeInstanceOf(GmailApiError);
    await expect(failure).rejects.toMatchObject({ status: 404 });
  });
});

describe("getGmailMessage", () => {
  it("says which part a nested attachment is, and how to fetch it", async () => {
    respond({
      id: "m1",
      threadId: "t1",
      payload: {
        partId: "",
        mimeType: "multipart/mixed",
        parts: [
          {
            partId: "0",
            mimeType: "multipart/related",
            parts: [
              {
                partId: "0.1",
                mimeType: "application/pdf",
                filename: "statement.pdf",
                body: { size: 2048, attachmentId: "att-1" },
              },
            ],
          },
        ],
      },
    });
    const message = await getGmailMessage("token", "m1");
    expect(message.attachments).toEqual([
      {
        filename: "statement.pdf",
        mimeType: "application/pdf",
        size: 2048,
        partId: "0.1",
        attachmentId: "att-1",
      },
    ]);
  });
});
