import { Hono } from "hono";

import { getSignedUrl, storagePathSchema } from "@workspace/storage/server";

import { AVATAR_PATH_PREFIX } from "../../lib/avatar";

/** Where avatars and logos are served from when the bucket is private. */
export const AVATAR_ROUTE = "/api/avatars";

/** Seconds a browser may reuse the redirect (the signed URL lasts 1 hour). */
const REDIRECT_MAX_AGE = 300;

/**
 * Avatars and organization logos from a private bucket (S3_PUBLIC_READ=false,
 * e.g. GCS with public access prevention). They are public by design, like
 * the `<bucket>.<endpoint>` URLs of a public bucket, so the route needs no
 * session; it only serves keys under `avatars/<owner>/<file>` and redirects
 * to a short-lived signed URL.
 */
export const avatarsRouter = new Hono().get("/:path{.+}", async (c) => {
  const parsed = storagePathSchema.safeParse(
    `${AVATAR_PATH_PREFIX}/${c.req.param("path")}`,
  );
  if (!parsed.success || parsed.data.split("/").length !== 3) {
    return c.notFound();
  }

  const { url } = await getSignedUrl({ path: parsed.data });
  c.header("Cache-Control", `private, max-age=${REDIRECT_MAX_AGE}`);
  return c.redirect(url, 302);
});
