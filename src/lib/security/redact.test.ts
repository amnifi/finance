import { describe, expect, it } from "vitest";
import { redactDeep, redactString } from "./redact";

describe("redactString", () => {
  it("redacts an agent token", () => {
    expect(redactString("token agt_ABCDEFGH.z9y8x7w6v5u4 rejected")).toBe(
      "token agt_[REDACTED] rejected",
    );
  });

  it("redacts PGPASSWORD", () => {
    expect(redactString("env PGPASSWORD=hunter2secret failed")).toBe(
      "env PGPASSWORD=[REDACTED] failed",
    );
  });

  it("redacts S3 presigned query parameters", () => {
    const input =
      "PUT https://bucket.s3.amazonaws.com/key?X-Amz-Signature=abc123&X-Amz-Credential=AKIAEXAMPLE timed out";
    expect(redactString(input)).toBe(
      "PUT https://bucket.s3.amazonaws.com/key?X-Amz-Signature=[REDACTED]&X-Amz-Credential=[REDACTED] timed out",
    );
  });

  it("redacts a Drive upload session id", () => {
    expect(redactString("upload_id=AEnB2UqLongSessionToken failed: 404")).toBe(
      "upload_id=[REDACTED] failed: 404",
    );
  });

  it("redacts a bearer token", () => {
    expect(redactString("Authorization: Bearer ya29.a0AfH6 failed")).toBe(
      "Authorization: Bearer [REDACTED] failed",
    );
  });

  it("leaves ordinary text untouched", () => {
    expect(redactString("container postgres-1 stopped cleanly")).toBe(
      "container postgres-1 stopped cleanly",
    );
  });
});

describe("redactDeep", () => {
  it("redacts string leaves inside nested objects and arrays", () => {
    const input = {
      copies: [
        { connector: "s3", error: "PGPASSWORD=hunter2secret rejected" },
        { connector: "drive", url: "upload_id=AEnB2UqSecretToken" },
      ],
      count: 2,
      ok: false,
      note: null,
    };
    expect(redactDeep(input)).toEqual({
      copies: [
        { connector: "s3", error: "PGPASSWORD=[REDACTED] rejected" },
        { connector: "drive", url: "upload_id=[REDACTED]" },
      ],
      count: 2,
      ok: false,
      note: null,
    });
  });

  it("passes primitives through unchanged", () => {
    expect(redactDeep(42)).toBe(42);
    expect(redactDeep(true)).toBe(true);
    expect(redactDeep(null)).toBeNull();
    expect(redactDeep(undefined)).toBeUndefined();
  });
});
