import { env } from "./env";

import type { Region } from "@workspace/shared/schema";

/**
 * Database URL for an organisation's region (#659). Only `ksa` is set up at
 * launch; `eu` and `us` stay placeholders until their hosts exist (#135).
 */
export const getDatabaseUrl = (region: Region): string => {
  const urls: Record<Region, string | undefined> = {
    ksa: env.DATABASE_URL,
    eu: env.DATABASE_URL_EU,
    us: env.DATABASE_URL_US,
  };
  const url = urls[region];
  if (!url) throw new Error(`No database configured for region "${region}"`);
  return url;
};
