import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { randomBase32 } from "@/lib/ids";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

const bucket = () => requiredEnv("STORAGE_S3_BUCKET");
const endpoint = () => process.env.STORAGE_S3_ENDPOINT;

let client: S3Client | undefined;

function s3Client(): S3Client {
  if (client) return client;
  client = new S3Client({
    region: requiredEnv("STORAGE_S3_REGION"),
    endpoint: endpoint(),
    // Custom S3-compatible endpoints (MinIO, R2, etc.) generally need
    // path-style addressing; virtual-hosted-style is the AWS default.
    forcePathStyle: Boolean(endpoint()),
    credentials: {
      accessKeyId: requiredEnv("STORAGE_S3_ACCESS_KEY_ID"),
      secretAccessKey: requiredEnv("STORAGE_S3_SECRET_ACCESS_KEY"),
    },
  });
  return client;
}

const AVATAR_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const AVATAR_CONTENT_TYPES: Record<string, string> = Object.fromEntries(
  Object.entries(AVATAR_EXTENSIONS).map(([type, ext]) => [ext, type]),
);

const AVATAR_KEY_PATTERN =
  /^avatars\/[A-Za-z0-9_-]+\/[a-z0-9]+\.(png|jpg|webp|gif)$/;

/** The bucket is private; avatars are served through this authenticated route. */
const AVATAR_ROUTE_PREFIX = "/api/avatars/";

export function avatarContentTypeExtension(contentType: string) {
  return AVATAR_EXTENSIONS[contentType];
}

/** Extracts the object key from a stored avatar URL, or null if it isn't one of ours. */
function avatarKeyFromUrl(url: string): string | null {
  const index = url.indexOf("/avatars/");
  if (index === -1) return null;
  const key = url.slice(index + 1).split(/[?#]/)[0];
  return AVATAR_KEY_PATTERN.test(key) ? key : null;
}

/** Uploads a user's avatar and returns the app URL it is served from. */
export async function uploadAvatar(
  userId: string,
  body: Buffer,
  contentType: string,
): Promise<string> {
  const extension = avatarContentTypeExtension(contentType);
  if (!extension)
    throw new Error(`Unsupported avatar content type: ${contentType}`);

  const file = `${randomBase32(16).toLowerCase()}.${extension}`;
  await s3Client().send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: `avatars/${userId}/${file}`,
      Body: body,
      ContentType: contentType,
    }),
  );
  return `${AVATAR_ROUTE_PREFIX}${userId}/${file}`;
}

export async function getAvatarObject(key: string) {
  if (!AVATAR_KEY_PATTERN.test(key)) return null;
  try {
    const result = await s3Client().send(
      new GetObjectCommand({ Bucket: bucket(), Key: key }),
    );
    if (!result.Body) return null;
    return {
      body: result.Body.transformToWebStream(),
      // Derived from the validated extension, never from stored metadata.
      contentType: AVATAR_CONTENT_TYPES[key.slice(key.lastIndexOf(".") + 1)],
      contentLength: result.ContentLength,
    };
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

/**
 * Best-effort delete of a user's previous avatar; never throws. Only keys under
 * the user's own prefix are deleted, since `user.image` can be set by the client.
 */
export async function deleteAvatar(userId: string, url: string) {
  const key = avatarKeyFromUrl(url);
  if (!key?.startsWith(`avatars/${userId}/`)) return;
  try {
    await s3Client().send(
      new DeleteObjectCommand({ Bucket: bucket(), Key: key }),
    );
  } catch (error) {
    console.error("[storage] failed to delete previous avatar", key, error);
  }
}
