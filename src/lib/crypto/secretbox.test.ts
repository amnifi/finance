import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  decrypt,
  decryptString,
  encrypt,
  encryptString,
  SecretboxDecryptError,
} from "./secretbox";

const ENV_VAR = "TEST_SECRETBOX_KEY";

beforeEach(() => {
  process.env[ENV_VAR] = randomBytes(32).toString("base64");
});

describe("secretbox", () => {
  it("round-trips a string", () => {
    const encoded = encryptString("a backup config's data key", ENV_VAR);
    expect(decryptString(encoded, ENV_VAR)).toBe("a backup config's data key");
  });

  it("round-trips raw bytes", () => {
    const plaintext = randomBytes(32);
    const encoded = encrypt(plaintext, ENV_VAR);
    expect(decrypt(encoded, ENV_VAR)).toEqual(plaintext);
  });

  it("produces a different ciphertext each time (random nonce)", () => {
    const a = encryptString("same plaintext", ENV_VAR);
    const b = encryptString("same plaintext", ENV_VAR);
    expect(a).not.toBe(b);
  });

  it("fails to decrypt under the wrong key", () => {
    const encoded = encryptString("secret", ENV_VAR);
    process.env[ENV_VAR] = randomBytes(32).toString("base64");
    expect(() => decryptString(encoded, ENV_VAR)).toThrow(
      SecretboxDecryptError,
    );
  });

  it("fails to decrypt a tampered payload", () => {
    const encoded = encryptString("secret", ENV_VAR);
    const bytes = Buffer.from(encoded, "base64");
    bytes[bytes.length - 1] ^= 0xff;
    expect(() => decrypt(bytes.toString("base64"), ENV_VAR)).toThrow(
      SecretboxDecryptError,
    );
  });

  it("does not report a missing key as an undecryptable payload", () => {
    const encoded = encryptString("secret", ENV_VAR);
    delete process.env[ENV_VAR];
    expect(() => decryptString(encoded, ENV_VAR)).toThrow(/is not set/);
    expect(() => decryptString(encoded, ENV_VAR)).not.toThrow(
      SecretboxDecryptError,
    );
  });

  it("throws a clear error when the env var is missing", () => {
    delete process.env.TEST_SECRETBOX_MISSING;
    expect(() => encryptString("x", "TEST_SECRETBOX_MISSING")).toThrow(
      /TEST_SECRETBOX_MISSING is not set/,
    );
  });

  it("throws when the key does not decode to 32 bytes", () => {
    process.env[ENV_VAR] = Buffer.from("too short").toString("base64");
    expect(() => encryptString("x", ENV_VAR)).toThrow(/32 bytes/);
  });
});
