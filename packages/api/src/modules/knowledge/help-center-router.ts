import { Hono } from "hono";

import { validate } from "../../middleware";
import {
  findHelpCenterWorkspace,
  getPublishedItem,
  helpCenterQuerySchema,
  listPublishedItems,
  publicSupportSlug,
  notFoundError,
  searchPublishedItems,
} from "./help-center";

/**
 * Public, read-only help center of a workspace (#520): no session, no
 * cookies. Only published items are served; an unknown workspace and one
 * with nothing published both read as not found, and every response names
 * the workspace by its public name and slug only.
 */
export const helpCenterRouter = new Hono()
  .get(
    "/:workspaceSlug",
    validate("query", helpCenterQuerySchema),
    async (c) => {
      const { q } = c.req.valid("query");
      const workspace = await findHelpCenterWorkspace(
        c.req.param("workspaceSlug") ?? "",
      );
      const articles = workspace ? await listPublishedItems(workspace.id) : [];
      if (!workspace || articles.length === 0) {
        throw notFoundError("Help center not found");
      }
      const results =
        q === undefined ? null : await searchPublishedItems(workspace.id, q);

      return c.json({
        workspace: { name: workspace.name, slug: workspace.slug },
        articles,
        results,
        supportSlug:
          results?.length === 0 ? await publicSupportSlug(workspace.id) : null,
      });
    },
  )
  .get("/:workspaceSlug/articles/:articleSlug", async (c) => {
    const workspace = await findHelpCenterWorkspace(
      c.req.param("workspaceSlug") ?? "",
    );
    const article = workspace
      ? await getPublishedItem(
          workspace.id,
          (c.req.param("articleSlug") ?? "").normalize("NFC").toLowerCase(),
        )
      : null;
    if (!workspace || !article) throw notFoundError("Article not found");

    return c.json({
      workspace: { name: workspace.name, slug: workspace.slug },
      article,
      supportSlug: await publicSupportSlug(workspace.id, article.slug),
    });
  });
