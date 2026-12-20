import { unpooledUrl } from "@workspace/db/url";

/**
 * The worker polls with `SKIP LOCKED` and holds long sessions, so it uses the
 * direct or session URL (#135): DATABASE_URL_UNPOOLED, else DATABASE_URL.
 * Imported by cli.ts right after the startup guard, before any module reads
 * DATABASE_URL.
 */
const { DATABASE_URL, DATABASE_URL_UNPOOLED } = process.env;
if (DATABASE_URL) {
  process.env.DATABASE_URL = unpooledUrl({
    DATABASE_URL,
    DATABASE_URL_UNPOOLED,
  });
}
