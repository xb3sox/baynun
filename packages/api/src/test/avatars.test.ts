import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { updateUserSchema } from "@workspace/auth";

import { env } from "../env";
import { getAvatarPath } from "../lib/avatar";
import { AVATAR_ROUTE, avatarsRouter } from "../modules/avatars/router";
import { getAvatarUrl } from "../modules/avatars/url";

const storageEnv = vi.hoisted(() => {
  // The real storage module validates its env at import; test values only.
  process.env.S3_BUCKET ??= "baynun-test";
  process.env.S3_ENDPOINT ??= "http://localhost:9";
  process.env.S3_ACCESS_KEY_ID ??= "test-key";
  process.env.S3_SECRET_ACCESS_KEY ??= "test-secret";
  process.env.URL ??= "http://localhost:3000";
  return { S3_PUBLIC_READ: true };
});

vi.mock("@workspace/storage/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/storage/env")>()),
  env: storageEnv,
}));

vi.mock("@workspace/storage/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/storage/server")>()),
  getPublicUrl: vi.fn<(input: { path: string }) => Promise<{ url: string }>>(
    ({ path }: { path: string }) =>
      Promise.resolve({ url: `https://baynun-test.s3.test/${path}` }),
  ),
  getSignedUrl: vi.fn<(input: { path: string }) => Promise<{ url: string }>>(
    ({ path }: { path: string }) =>
      Promise.resolve({
        url: `https://s3.test/baynun-test/${path}?X-Amz-Signature=sig`,
      }),
  ),
}));

const app = new Hono().route("/api/avatars", avatarsRouter);

const PATH = "avatars/user-1/0b3c.png";

describe("avatar URLs", () => {
  beforeEach(() => {
    storageEnv.S3_PUBLIC_READ = true;
  });

  it("uses the bucket's public URL when the bucket is public (unchanged)", async () => {
    await expect(getAvatarUrl({ path: PATH })).resolves.toEqual({
      url: `https://baynun-test.s3.test/${PATH}`,
    });
  });

  it("uses the app route, absolute on URL, when the bucket is private; the key reads back", async () => {
    storageEnv.S3_PUBLIC_READ = false;

    const { url } = await getAvatarUrl({ path: PATH });

    expect(url).toBe(
      new URL(`${AVATAR_ROUTE}/user-1/0b3c.png`, env.URL).toString(),
    );
    expect(url).toMatch(/^https?:\/\//);
    // The app's update schema (z.url) accepts it; Better Auth takes any string.
    expect(updateUserSchema.safeParse({ image: url }).success).toBe(true);
    expect(getAvatarPath({ avatar: url, ownerId: "user-1" })).toBe(PATH);
  });
});

describe("GET /api/avatars/*", () => {
  it("redirects to a short-lived signed URL of the avatar", async () => {
    const res = await app.request("/api/avatars/user-1/0b3c.png");

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `https://s3.test/baynun-test/${PATH}?X-Amz-Signature=sig`,
    );
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
  });

  it.each([
    "/api/avatars/user-1",
    "/api/avatars/user-1/a/b.png",
    "/api/avatars/user-1/..%2F..%2Fsecret.pdf",
    "/api/avatars/..%2Fworkspace%2Ffile.pdf",
  ])("refuses %s (only avatars/<owner>/<file>)", async (url) => {
    const res = await app.request(url);

    expect(res.status).toBe(404);
  });
});
