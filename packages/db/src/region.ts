import { env } from "./env";

import type { Region } from "@workspace/shared/schema";

/**
 * Database URL for an organisation's region (#659). Only `ksa` is set up at
 * launch; `eu` and `us` stay placeholders until their hosts exist (#135).
 * Regions map by variable only, never by host name: `ksa` is whatever
 * DATABASE_URL points at (Supabase Frankfurt for now, see
 * docs/runbooks/supabase-vercel.md), so a host is never guessed into a region.
 */
export const getDatabaseUrl = (
  region: Region,
  source: RegionUrlSource = env,
): string => {
  const urls: Record<Region, string | undefined> = {
    ksa: source.DATABASE_URL,
    eu: source.DATABASE_URL_EU,
    us: source.DATABASE_URL_US,
  };
  const url = urls[region];
  if (!url) throw new Error(`No database configured for region "${region}"`);
  return url;
};

interface RegionUrlSource {
  DATABASE_URL?: string;
  DATABASE_URL_EU?: string;
  DATABASE_URL_US?: string;
}
