/** Uploads one call recording to the workspace's object storage (#529). */
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";
import { getUploadUrl } from "@workspace/storage/server";

const UPLOAD_TIMEOUT_MS = 60_000;

export async function uploadRecording(
  path: string,
  contentType: string,
  audio: Uint8Array,
): Promise<void> {
  const { url } = await getUploadUrl({
    path,
    contentType,
    contentLength: audio.byteLength,
  });
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "content-type": contentType,
      "content-length": String(audio.byteLength),
    },
    body: new Uint8Array(audio),
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "storage.upload_failed",
      message: `Failed to store call recording (${res.status})`,
    });
  }
}
