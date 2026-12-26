import { Hono } from "hono";
import * as z from "zod";

import {
  acceptAgreement,
  auth,
  hasAcceptedAgreement,
} from "@workspace/auth/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";
import {
  getDeleteUrl,
  getUploadUrl,
  getObjectUrlSchema,
} from "@workspace/storage/server";

import {
  createAvatarPath,
  isOwnedAvatarPath,
  uploadAvatarSchema,
} from "../../lib/avatar";
import { enforceAuth, enforceVerifiedUser, validate } from "../../middleware";
import { getAvatarUrl } from "../avatars/url";
import { getSession, getSessions } from "./queries";

export const userRouter = new Hono()
  .use(enforceAuth)
  .get("/agreement", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ accepted: await hasAcceptedAgreement(c.var.user.id) });
  })
  .post(
    "/agreement",
    enforceVerifiedUser,
    validate("json", z.object({ version: z.string().min(1).max(64) })),
    async (c) => {
      const session = await auth.api.getSession({
        headers: c.req.raw.headers,
      });
      // Support staff cannot accept in a customer's name (#1031).
      if (session?.session.impersonatedBy) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }
      const accepted = await acceptAgreement({
        userId: c.var.user.id,
        version: c.req.valid("json").version,
      });
      if (!accepted) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "organization:error.agreementChanged",
        });
      }
      return c.json({ accepted });
    },
  )
  .get("/sessions", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await getSessions(c.var.user.id));
  })
  .post(
    "/sessions/:id/revoke",
    validate("param", z.object({ id: z.string().min(1) })),
    async (c) => {
      const [session] = await getSession({
        id: c.req.valid("param").id,
        userId: c.var.user.id,
      });

      if (!session) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.notFound",
        });
      }

      return c.json(
        await auth.api.revokeSession({
          headers: c.req.raw.headers,
          body: { token: session.token },
        }),
      );
    },
  )
  .post(
    "/avatar",
    enforceVerifiedUser,
    validate("json", uploadAvatarSchema),
    async (c) => {
      const { contentType, contentLength } = c.req.valid("json");
      const path = createAvatarPath({ ownerId: c.var.user.id, contentType });

      const [{ url: uploadUrl }, { url: publicUrl }] = await Promise.all([
        getUploadUrl({ path, contentType, contentLength }),
        getAvatarUrl({ path }),
      ]);

      return c.json({ uploadUrl, publicUrl, path });
    },
  )
  .delete("/avatar", validate("query", getObjectUrlSchema), async (c) => {
    const { path } = c.req.valid("query");

    if (!isOwnedAvatarPath({ path, ownerId: c.var.user.id })) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }

    return c.json(await getDeleteUrl({ path }));
  });
