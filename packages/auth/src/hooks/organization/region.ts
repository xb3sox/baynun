import { APIError } from "better-auth/api";

import { regionSchema } from "@workspace/shared/schema";

import type { Region } from "@workspace/shared/schema";

/**
 * Regions a new workspace may choose. Only `ksa` until tenant operations
 * (queries, uploads, jobs) route by region; offering `eu` or `us` sooner
 * would record a region while the data still lands in KSA (#659, #135).
 */
export const SIGNUP_REGIONS: readonly Region[] = ["ksa"];

/**
 * Issue #659: a workspace's data region is chosen at signup (default `ksa`)
 * and fixed afterwards.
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
  if (!SIGNUP_REGIONS.includes(parsed.data)) {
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
