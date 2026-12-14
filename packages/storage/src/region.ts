import { env } from "./providers/env";

import type { Region } from "@workspace/shared/schema";

/**
 * S3 endpoint for an organisation's region (#659). Only `ksa` is set up at
 * launch; `eu` and `us` stay placeholders until their hosts exist (#135).
 */
export const getStorageEndpoint = (region: Region): string => {
  const endpoints: Record<Region, string | undefined> = {
    ksa: env.S3_ENDPOINT,
    eu: env.S3_ENDPOINT_EU,
    us: env.S3_ENDPOINT_US,
  };
  const endpoint = endpoints[region];
  if (!endpoint) {
    throw new Error(`No storage configured for region "${region}"`);
  }
  return endpoint;
};
