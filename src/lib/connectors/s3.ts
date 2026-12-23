import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { decryptString, encryptString } from "@/lib/crypto/secretbox";
import type { S3ConnectorConfig } from "@/lib/db/schema/connectors";
import type { ConnectorRow } from "./connector";

/**
 * The `s3` connector: AWS, Backblaze B2, Cloudflare R2 or MinIO. Finance
 * bills are small and held in memory, so each object is written, read and
 * deleted in a single request.
 */

export type S3Credentials = { accessKeyId: string; secretAccessKey: string };

function s3ConfigOf(connector: ConnectorRow): S3ConnectorConfig {
  return connector.config as S3ConnectorConfig;
}

function credentialsOf(connector: ConnectorRow): S3Credentials {
  if (!connector.credentialsEncrypted) {
    throw new Error(`s3 connector ${connector.id} has no credentials`);
  }
  return JSON.parse(
    decryptString(connector.credentialsEncrypted),
  ) as S3Credentials;
}

function clientFor(connector: ConnectorRow): S3Client {
  const config = s3ConfigOf(connector);
  const credentials = credentialsOf(connector);
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint || undefined,
    // Custom S3-compatible endpoints (B2, R2, MinIO) generally need
    // path-style addressing; virtual-hosted-style is the AWS default.
    forcePathStyle: Boolean(config.endpoint),
    credentials,
  });
}

/** Encrypts raw access-key credentials for `connectors.credentials_encrypted`. */
export function encryptS3Credentials(credentials: S3Credentials): string {
  return encryptString(JSON.stringify(credentials));
}

/**
 * Joins a connector's key prefix, a sub-path and a file name into one S3
 * object key. Every segment is trimmed of slashes so an empty prefix or
 * sub-path never produces a leading `/` — S3 keys are opaque strings, not
 * filesystem paths.
 */
export function resolveS3Key(
  prefix: string | null | undefined,
  subPath: string | null | undefined,
  filename: string,
): string {
  return [prefix, subPath, filename]
    .filter((segment): segment is string => Boolean(segment?.length))
    .map((segment) => segment.replace(/^\/+|\/+$/g, ""))
    .filter((segment) => segment.length > 0)
    .join("/");
}

export type TestS3ConnectionInput = S3ConnectorConfig & S3Credentials;

/**
 * `HeadBucket`, then a put + delete of a small probe object under the
 * prefix — the exact check the plan calls for. Used by the "Test connection"
 * button before a connector is ever saved, so it never touches the
 * `connectors` table.
 */
export async function testS3Connection(
  input: TestS3ConnectionInput,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const client = new S3Client({
    region: input.region,
    endpoint: input.endpoint || undefined,
    forcePathStyle: Boolean(input.endpoint),
    credentials: {
      accessKeyId: input.accessKeyId,
      secretAccessKey: input.secretAccessKey,
    },
  });

  try {
    await client.send(new HeadBucketCommand({ Bucket: input.bucket }));
  } catch (error) {
    return { ok: false, error: `Bucket not reachable: ${describe(error)}` };
  }

  const probeKey = resolveS3Key(
    input.prefix,
    null,
    `.finance-probe-${Date.now()}`,
  );
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: input.bucket,
        Key: probeKey,
        Body: Buffer.from("finance connection test"),
      }),
    );
  } catch (error) {
    return {
      ok: false,
      error: `Could not write to the bucket: ${describe(error)}`,
    };
  }
  try {
    await client.send(
      new DeleteObjectCommand({ Bucket: input.bucket, Key: probeKey }),
    );
  } catch (error) {
    return {
      ok: false,
      error: `Wrote a test object but could not delete it: ${describe(error)}`,
    };
  }

  return { ok: true };
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

/**
 * Writes a small object in one request. For files the app holds in memory
 * (finance bills).
 */
export async function putS3Object(
  connector: ConnectorRow,
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<void> {
  const config = s3ConfigOf(connector);
  await clientFor(connector).send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

/** The object's bytes as a web stream, or null when it no longer exists. */
export async function getS3Object(
  connector: ConnectorRow,
  key: string,
): Promise<ReadableStream | null> {
  const config = s3ConfigOf(connector);
  try {
    const result = await clientFor(connector).send(
      new GetObjectCommand({ Bucket: config.bucket, Key: key }),
    );
    return result.Body ? result.Body.transformToWebStream() : null;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "NoSuchKey" || error.name === "NotFound")
    ) {
      return null;
    }
    throw error;
  }
}

/** Removes one object. Deleting a key that is already gone is not an error. */
export async function deleteS3Object(
  connector: ConnectorRow,
  key: string,
): Promise<void> {
  const config = s3ConfigOf(connector);
  await clientFor(connector).send(
    new DeleteObjectCommand({ Bucket: config.bucket, Key: key }),
  );
}
