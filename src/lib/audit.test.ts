import { afterEach, describe, expect, it, vi } from "vitest";
import { clientIpFromHeaders } from "./audit";

describe("clientIpFromHeaders", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("records only the address the install's proxy vouches for", () => {
    const headers = new Headers({
      "cf-connecting-ip": "198.51.100.1",
      "x-real-ip": "198.51.100.2",
      "x-forwarded-for": "203.0.113.9",
    });
    expect(clientIpFromHeaders(headers)).toBe("203.0.113.9");
    vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
    expect(clientIpFromHeaders(headers)).toBe("198.51.100.1");
  });

  it("keeps an IPv6 address whole", () => {
    expect(
      clientIpFromHeaders(new Headers({ "x-forwarded-for": "2001:db8::1:2" })),
    ).toBe("2001:0db8:0000:0000:0000:0000:0001:0002");
  });
});
