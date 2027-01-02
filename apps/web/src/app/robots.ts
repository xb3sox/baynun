import { pathsConfig } from "~/config/paths";
import { seoOptions } from "~/lib/metadata";
import { buildRobots } from "~/lib/seo";

import type { MetadataRoute } from "next";

/**
 * Public pages are crawlable. The private areas are disallowed here and also
 * carry a `noindex` meta tag (see their layouts).
 */
export default function robots(): MetadataRoute.Robots {
  return buildRobots(seoOptions, [
    pathsConfig.admin.index,
    "/auth",
    pathsConfig.dashboard.user.index,
    pathsConfig.setup.index,
    "/chat", // hosted agent chat pages (per customer, noindex)
    "/invoice", // printable tax invoices
  ]);
}
