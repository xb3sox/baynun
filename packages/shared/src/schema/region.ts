import * as z from "zod";

/**
 * Where an organisation's data lives (#659). Set once at signup and fixed
 * afterwards; only `ksa` is configured at launch.
 */
export const REGIONS = ["ksa", "eu", "us"] as const;

export const regionSchema = z.enum(REGIONS);

export type Region = z.infer<typeof regionSchema>;

export const DEFAULT_REGION: Region = "ksa";
