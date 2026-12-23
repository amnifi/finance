import { afterEach, describe, expect, it, vi } from "vitest";
import {
  networkReason,
  runWebSearch,
  searchWeb,
  shapeResults,
} from "./web-search";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

afterEach(() => vi.unstubAllGlobals());

describe("shapeResults", () => {
  it("keeps web results and cuts the rest down", () => {
    const shaped = shapeResults("rbi repo rate", {
      results: [
        { title: "RBI", url: "https://rbi.org.in", content: "x".repeat(900) },
        { title: "Bad", url: "javascript:alert(1)" },
      ],
      answers: [{ answer: "6.5%" }, "plain"],
      suggestions: ["a", "b"],
    });
    expect(shaped.results).toHaveLength(1);
    expect(shaped.results[0].snippet).toHaveLength(500);
    expect(shaped.answers).toEqual(["6.5%", "plain"]);
    expect(shapeResults("q", null).results).toEqual([]);
  });
});

describe("searchWeb", () => {
  it("searches without credentials when none are set", async () => {
    const fetchMock = vi.fn(async () => json({ results: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await searchWeb(
      { baseUrl: "http://searxng:8080", oauth: null },
      { query: "fd rates", timeRange: "month", categories: ["news"] },
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(
      "http://searxng:8080/search?q=fd+rates&format=json&categories=news&time_range=month",
    );
    expect(
      (init.headers as Record<string, string>).Authorization,
    ).toBeUndefined();
  });

  it("mints a token, reuses it, and retries once when turned away", async () => {
    const oauth = {
      tokenUrl: "https://sso.example.com/token",
      clientId: "id",
      clientSecret: `secret-${Math.random()}`,
      scope: "openid",
    };
    let tokens = 0;
    let searches = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === oauth.tokenUrl) {
        tokens++;
        return json({ access_token: `t${tokens}`, expires_in: 3600 });
      }
      searches++;
      // The first search finds its token rejected.
      return searches === 1
        ? new Response(null, { status: 302 })
        : json({ results: [{ title: "ok", url: "https://ok.example" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const target = { baseUrl: "https://search.example.com", oauth };

    const first = await searchWeb(target, { query: "a" });
    expect(first.results).toHaveLength(1);
    expect(tokens).toBe(2);
    await searchWeb(target, { query: "b" });
    expect(tokens).toBe(2);
    const last = fetchMock.mock.calls.at(-1) as unknown as [
      string,
      RequestInit,
    ];
    expect((last[1].headers as Record<string, string>).Authorization).toBe(
      "Bearer t2",
    );
  });

  it("tells the model when JSON is not allowed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 403 })),
    );
    const result = await runWebSearch(
      { baseUrl: "http://searxng:8080", oauth: null },
      { query: "x" },
    );
    expect(result.error).toBe(true);
    expect(result.content).toMatch(/search\.formats/);
  });

  it("refuses bad input", async () => {
    const result = await runWebSearch(
      { baseUrl: "http://searxng:8080", oauth: null },
      { query: "" },
    );
    expect(result.error).toBe(true);
  });
});

describe("networkReason", () => {
  it("names the network failure", () => {
    const refused = new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
    });
    expect(networkReason(refused)).toBe("ECONNREFUSED");
    expect(networkReason(new DOMException("aborted", "TimeoutError"))).toBe(
      "timed out",
    );
  });
});
