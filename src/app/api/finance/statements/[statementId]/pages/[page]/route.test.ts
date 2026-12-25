import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { statementPage } from "@/lib/finance/statement-preview";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));
vi.mock("@/lib/app-access", () => ({ requireApp: vi.fn() }));
vi.mock("@/lib/finance/statement-preview", () => ({ statementPage: vi.fn() }));

const get = (page: string) =>
  GET(new Request("http://localhost/x"), {
    params: Promise.resolve({ statementId: "fst_1", page }),
  });

beforeEach(() => {
  vi.mocked(auth.api.getSession)
    .mockReset()
    .mockResolvedValue({ user: { id: "usr_asha" } } as never);
  vi.mocked(requireApp).mockReset().mockResolvedValue(true);
  vi.mocked(statementPage)
    .mockReset()
    .mockResolvedValue({ ok: true, png: new Uint8Array([1, 2]), pages: 3 });
});

describe("GET a statement's page", () => {
  it("sends the picture, to be kept nowhere", async () => {
    const response = await get("2");
    expect(statementPage).toHaveBeenCalledWith("usr_asha", "fst_1", 2);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("X-Page-Count")).toBe("3");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2]),
    );
  });

  it("opens nothing for someone signed out or without Finance", async () => {
    vi.mocked(requireApp).mockResolvedValueOnce(false);
    expect((await get("1")).status).toBe(403);
    vi.mocked(auth.api.getSession).mockResolvedValueOnce(null);
    expect((await get("1")).status).toBe(401);
    expect(statementPage).not.toHaveBeenCalled();
  });

  it("passes a refusal on, uncached", async () => {
    vi.mocked(statementPage).mockResolvedValue({
      ok: false,
      status: 409,
      error: "Why.",
    });
    const response = await get("1");
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "Why." });
  });

  it.each(["0", "x", "1e2", "-1", "9999"])(
    "takes %s for no page",
    async (page) => {
      await get(page);
      expect(statementPage).toHaveBeenCalledWith("usr_asha", "fst_1", 0);
    },
  );
});
