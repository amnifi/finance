const DRIVE_FILES_ENDPOINT = "https://www.googleapis.com/drive/v3/files";
const DRIVE_ABOUT_ENDPOINT = "https://www.googleapis.com/drive/v3/about";
const DRIVE_UPLOAD_ENDPOINT =
  "https://www.googleapis.com/upload/drive/v3/files";

export class GoogleDriveApiError extends Error {}

/**
 * Created once per connection. Under `drive.file` the app can only see files
 * it created, so putting everything under this one folder is what makes
 * every later upload (finance bills) land somewhere the app can find again.
 */
export async function createDriveFolder(accessToken: string): Promise<string> {
  const response = await fetch(DRIVE_FILES_ENDPOINT, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      name: "Finance Bills",
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };
  if (!response.ok || !data.id) {
    throw new GoogleDriveApiError(
      data.error?.message ?? "failed to create the Drive folder",
    );
  }
  return data.id;
}

/**
 * Deletes a file the app created (a removed finance bill). `drive.file`
 * scope only permits deleting files this app's own credentials created —
 * exactly what that needs and nothing wider.
 */
export async function deleteFile(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const response = await fetch(
    `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(fileId)}`,
    {
      method: "DELETE",
      headers: { authorization: `Bearer ${accessToken}` },
    },
  );
  // Already gone is the outcome pruning wants; not a reason to retry.
  if (!response.ok && response.status !== 404) {
    const data = (await response.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    throw new GoogleDriveApiError(
      data.error?.message ?? `failed to delete Drive file ${fileId}`,
    );
  }
}

/**
 * Uploads a small file in one multipart request and returns its file id.
 * For files the app already holds in memory (finance bills).
 */
export async function uploadSmallFile(
  accessToken: string,
  folderId: string,
  name: string,
  contentType: string,
  body: Uint8Array,
): Promise<string> {
  const boundary = `finance-${crypto.randomUUID()}`;
  const metadata = JSON.stringify({ name, parents: [folderId] });
  const encoder = new TextEncoder();
  const multipart = new Blob([
    encoder.encode(
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\ncontent-type: ${contentType}\r\n\r\n`,
    ),
    body as Uint8Array<ArrayBuffer>,
    encoder.encode(`\r\n--${boundary}--`),
  ]);
  const response = await fetch(
    `${DRIVE_UPLOAD_ENDPOINT}?uploadType=multipart&fields=id`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": `multipart/related; boundary=${boundary}`,
      },
      body: multipart,
    },
  );
  const data = (await response.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };
  if (!response.ok || !data.id) {
    throw new GoogleDriveApiError(
      data.error?.message ?? "failed to upload the file to Drive",
    );
  }
  return data.id;
}

/**
 * A file's bytes as a web stream, or null when it is gone. `drive.file`
 * covers reading back anything this app created.
 */
export async function downloadFile(
  accessToken: string,
  fileId: string,
): Promise<ReadableStream | null> {
  const response = await fetch(
    `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  );
  if (response.status === 404) return null;
  if (!response.ok || !response.body) {
    throw new GoogleDriveApiError(`failed to read Drive file ${fileId}`);
  }
  return response.body;
}

export type DriveQuota = {
  limitBytes: number | null;
  usageBytes: number | null;
};

/** Best-effort: a consumer account reports a 15 GB limit; a Workspace account may report none. */
export async function getDriveQuota(
  accessToken: string,
): Promise<DriveQuota | null> {
  const response = await fetch(`${DRIVE_ABOUT_ENDPOINT}?fields=storageQuota`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) return null;
  const data = (await response.json().catch(() => ({}))) as {
    storageQuota?: { limit?: string; usage?: string };
  };
  const quota = data.storageQuota;
  if (!quota) return null;
  return {
    limitBytes: quota.limit ? Number(quota.limit) : null,
    usageBytes: quota.usage ? Number(quota.usage) : null,
  };
}
