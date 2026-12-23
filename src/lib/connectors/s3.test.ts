import { describe, expect, it } from "vitest";
import { resolveS3Key } from "./s3";

describe("resolveS3Key", () => {
  it("joins prefix, sub-path and filename", () => {
    expect(
      resolveS3Key("finance", "production/db", "archive.tar.zst.enc"),
    ).toBe("finance/production/db/archive.tar.zst.enc");
  });

  it("omits an empty prefix without a leading slash", () => {
    expect(resolveS3Key(undefined, null, "archive.tar.zst.enc")).toBe(
      "archive.tar.zst.enc",
    );
  });

  it("omits an empty sub-path", () => {
    expect(resolveS3Key("finance", null, "archive.tar.zst.enc")).toBe(
      "finance/archive.tar.zst.enc",
    );
  });

  it("strips leading and trailing slashes from every segment", () => {
    expect(
      resolveS3Key("/finance/", "/production/db/", "archive.tar.zst.enc"),
    ).toBe("finance/production/db/archive.tar.zst.enc");
  });
});
