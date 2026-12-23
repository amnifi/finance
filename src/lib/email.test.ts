import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn().mockResolvedValue(undefined);
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail }) },
}));

const { sendEmail } = await import("./email");
const { isReservedEmail } = await import("./email-domains");

beforeEach(() => sendMail.mockClear());

describe("isReservedEmail", () => {
  it.each([
    "a@example.com",
    "a@EXAMPLE.net",
    "a@example.org",
    "a@mail.example.com",
    "a@corp.example",
    "a@host.test",
    "mockup@example.test",
    "a@foo.invalid",
    "a@dev.localhost",
    "a@localhost",
    "a@intranet",
    "no-at-sign",
  ])("treats %s as reserved", (address) => {
    expect(isReservedEmail(address)).toBe(true);
  });

  it.each([
    "a@gmail.com",
    "a@amnifi.com",
    "a@notexample.com",
    "a@mail.example-corp.io",
  ])("allows %s", (address) => {
    expect(isReservedEmail(address)).toBe(false);
  });
});

describe("sendEmail", () => {
  it("skips a reserved domain without throwing", async () => {
    await expect(
      sendEmail({ to: "a@example.test", subject: "Hi", html: "<p>Hi</p>" }),
    ).resolves.toBeUndefined();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("sends to a real domain", async () => {
    await sendEmail({ to: "a@gmail.com", subject: "Hi", html: "<p>Hi</p>" });
    expect(sendMail).toHaveBeenCalledOnce();
  });
});
