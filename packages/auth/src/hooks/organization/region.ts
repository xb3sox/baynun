import { APIError } from "better-auth/api";

import { getDatabaseUrl } from "@workspace/db/region";
import { regionSchema } from "@workspace/shared/schema";
import { getStorageEndpoint } from "@workspace/storage/region";

/**
 * Issue #659: a workspace's data region is chosen at signup (default `ksa`)
 * and fixed afterwards. Only regions with a configured database and storage
 * are offered.
 */
export const assertSignupRegion = (organization: Record<string, unknown>) => {
  if (!("region" in organization) || organization.region === undefined) {
    return;
  }
  const parsed = regionSchema.safeParse(organization.region);
  if (!parsed.success) {
    throw new APIError("BAD_REQUEST", {
      code: "INVALID_REGION",
      message: "Unknown data region.",
    });
  }
  try {
    getDatabaseUrl(parsed.data);
    getStorageEndpoint(parsed.data);
  } catch {
    throw new APIError("BAD_REQUEST", {
      code: "REGION_NOT_AVAILABLE",
      message: `The "${parsed.data}" data region is not available yet.`,
    });
  }
};

export const assertRegionNotChanged = (
  organization: Record<string, unknown>,
) => {
  if ("region" in organization) {
    throw new APIError("BAD_REQUEST", {
      code: "REGION_IS_FIXED",
      message: "A workspace's data region cannot be changed.",
    });
  }
};
