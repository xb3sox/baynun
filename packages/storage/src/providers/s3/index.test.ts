import { beforeAll, describe, expect, it, vi } from "vitest";

import type { strategy as S3Strategy } from "./index";

// GCS XML API settings (#134); RustFS and AWS S3 take the same client.
const ENDPOINT = "https://storage.googleapis.com";

let strategy: typeof S3Strategy;

beforeAll(async () => {
  vi.stubEnv("S3_BUCKET", "baynun-test");
  vi.stubEnv("S3_ENDPOINT", ENDPOINT);
  vi.stubEnv("S3_REGION", "auto");
  vi.stubEnv("S3_ACCESS_KEY_ID", "GOOG1TESTKEY");
  vi.stubEnv("S3_SECRET_ACCESS_KEY", "test-secret-not-real");
  ({ strategy } = await import("./index"));
});

/** Presigned query parameters that S3-compatible stores may not implement. */
const checksumParams = (url: string) =>
  [...new URL(url).searchParams.keys()].filter((key) => {
    const name = key.toLowerCase();
    return (
      name.startsWith("x-amz-checksum") ||
      name === "x-amz-sdk-checksum-algorithm"
    );
  });

describe("s3 presigned URLs", () => {
  it("upload URLs carry no checksum parameters and still sign type and size", async () => {
    const { url } = await strategy.getUploadUrl({
      path: "avatars/user-1/photo.png",
      contentType: "image/png",
      contentLength: 1024,
    });

    expect(checksumParams(url)).toEqual([]);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      `${ENDPOINT}/baynun-test/avatars/user-1/photo.png`,
    );
    expect(parsed.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host",
    );
  });

  it("download and delete URLs carry no checksum parameters", async () => {
    const [{ url: getUrl }, { url: deleteUrl }] = await Promise.all([
      strategy.getSignedUrl({ path: "avatars/user-1/photo.png" }),
      strategy.getDeleteUrl({ path: "avatars/user-1/photo.png" }),
    ]);

    expect(checksumParams(getUrl)).toEqual([]);
    expect(checksumParams(deleteUrl)).toEqual([]);
    expect(new URL(getUrl).searchParams.get("X-Amz-Algorithm")).toBe(
      "AWS4-HMAC-SHA256",
    );
  });
});
