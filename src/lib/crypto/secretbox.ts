import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for secrets at rest: OAuth refresh tokens and S3
 * connector credentials. Not for high-volume hashing.
 *
 * Wire format (base64): `[version:1][nonce:12][ciphertext][tag:16]`. The
 * version byte lets a future master-key rotation add `CURRENT_VERSION = 2`
 * reading a second env var while old ciphertexts still decode under the
 * version they were written with.
 */

const CURRENT_VERSION = 1;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const DEFAULT_ENV_VAR = "BACKUP_ENCRYPTION_KEY";

function masterKey(envVar: string): Buffer {
  const value = process.env[envVar];
  if (!value) {
    throw new Error(
      `${envVar} is not set. Generate one with \`openssl rand -base64 32\`.`,
    );
  }
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) {
    throw new Error(`${envVar} must decode to 32 bytes (AES-256).`);
  }
  return key;
}

/**
 * The ciphertext itself cannot be opened: corrupt, truncated, or sealed with
 * a different master key than the one this process holds. Distinct from a
 * missing or malformed key, which is a server misconfiguration rather than
 * a bad stored value.
 */
export class SecretboxDecryptError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SecretboxDecryptError";
  }
}

export function encrypt(plaintext: Buffer, envVar = DEFAULT_ENV_VAR): string {
  const key = masterKey(envVar);
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([
    Buffer.from([CURRENT_VERSION]),
    nonce,
    ciphertext,
    tag,
  ]).toString("base64");
}

export function decrypt(encoded: string, envVar = DEFAULT_ENV_VAR): Buffer {
  const payload = Buffer.from(encoded, "base64");
  if (payload.length < 1 + NONCE_LENGTH + TAG_LENGTH) {
    throw new SecretboxDecryptError("secretbox payload is too short");
  }
  const version = payload[0];
  if (version !== CURRENT_VERSION) {
    throw new SecretboxDecryptError(
      `unsupported secretbox version: ${version}`,
    );
  }
  const nonce = payload.subarray(1, 1 + NONCE_LENGTH);
  const tag = payload.subarray(payload.length - TAG_LENGTH);
  const ciphertext = payload.subarray(
    1 + NONCE_LENGTH,
    payload.length - TAG_LENGTH,
  );
  const key = masterKey(envVar);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    throw new SecretboxDecryptError(
      `secretbox payload does not authenticate under ${envVar}`,
      { cause: error },
    );
  }
}

export function encryptString(
  plaintext: string,
  envVar = DEFAULT_ENV_VAR,
): string {
  return encrypt(Buffer.from(plaintext, "utf8"), envVar);
}

export function decryptString(
  encoded: string,
  envVar = DEFAULT_ENV_VAR,
): string {
  return decrypt(encoded, envVar).toString("utf8");
}
