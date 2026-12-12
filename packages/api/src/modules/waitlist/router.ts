import { Hono } from "hono";
import * as z from "zod";

import { consumeWaitlistUnsubscribeLimit } from "../../lib/contact-rate-limit";
import { unsubscribeWaitlist, waitlistUnsubscribePath } from "./service";

/** The signed link's fields; anything else is treated as a bad link. */
const linkSchema = z.object({
  id: z.string().min(1).max(64),
  token: z.string().min(1).max(128),
});

/**
 * Public waitlist routes (issue #640). `POST /unsubscribe` is the RFC 8058
 * one-click target of the List-Unsubscribe header: mail clients post it
 * without cookies or an Origin, so it is exempt from the CSRF check and the
 * signed token is the only authority. The token is checked first (an HMAC,
 * no database call): a valid one always deletes the entry and is never rate
 * limited, so a flood of junk tokens cannot block real unsubscribes. Only bad
 * tokens are charged to the limiter. It answers the same whether or not the
 * token is good or the entry exists, so it reveals nothing.
 */
export const waitlistPublicRouter = new Hono()
  .post("/unsubscribe", async (c) => {
    c.header("Cache-Control", "no-store");
    const link = linkSchema.safeParse({
      id: c.req.query("id"),
      token: c.req.query("token"),
    });
    const isValid =
      link.success &&
      (await unsubscribeWaitlist(link.data.id, link.data.token));
    if (
      !isValid &&
      !(await consumeWaitlistUnsubscribeLimit(c.req.raw.headers))
    ) {
      return c.json({ ok: false }, 429);
    }
    return c.json({ ok: true }, 200);
  })
  // A client without one-click support opens the URL: show the page, whose
  // button posts (so link scanners unsubscribe no one).
  .get("/unsubscribe", (c) => {
    c.header("Cache-Control", "no-store");
    return c.redirect(
      waitlistUnsubscribePath(
        c.req.query("locale"),
        c.req.query("id") ?? "",
        c.req.query("token") ?? "",
      ),
      303,
    );
  });
