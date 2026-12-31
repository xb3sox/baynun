import { createMiddleware } from "hono/factory";

import { eq } from "@workspace/db";
import { organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { env } from "../../env";

/** The integrations page of a workspace: where a store connect starts. */
export async function storeConnectPath(workspaceId: string): Promise<string> {
  const [workspace] = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  return workspace?.slug
    ? `/dashboard/${encodeURIComponent(workspace.slug)}/settings/integrations`
    : "/dashboard";
}

/**
 * A cancelled or failed connect takes the browser back to the page it started
 * from, with `?<provider>=cancelled|failed`, never to an API error (#1079).
 * The path comes from the signed state (`startPath` refuses a forged one), so
 * nothing in the request can redirect elsewhere, and the provider's error text
 * goes no further. Callers that do not ask for a page keep the status code.
 */
export function returnToStartOnFailure(
  provider: "salla" | "zid" | "notion" | "google_drive",
  startPath: (rawState: string) => string | Promise<string>,
) {
  return createMiddleware(async (c, next) => {
    if (!c.req.header("accept")?.includes("text/html")) return next();
    const providerError = c.req.query("error");
    if (providerError === undefined) {
      await next();
      if (c.res.status < 400) return;
    }
    let path = "/dashboard";
    try {
      path = await startPath(c.req.query("state") ?? "");
    } catch {
      // No state we signed: the dashboard.
    }
    const outcome = providerError === "access_denied" ? "cancelled" : "failed";
    const baseUrl = env.URL?.replace(/\/+$/, "") ?? "";
    c.res = c.redirect(`${baseUrl}${path}?${provider}=${outcome}`, 302);
  });
}
