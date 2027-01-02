/** Waitlist form and admin schemas (issue #582); light enough for the landing bundle. */
import * as z from "zod";

import { HEARD_FROM_OPTIONS } from "@workspace/auth";

/** Store platforms the waitlist form offers (issue #582). */
export const WAITLIST_PLATFORMS = ["salla", "zid", "other"] as const;

export type WaitlistPlatform = (typeof WAITLIST_PLATFORMS)[number];

export const WAITLIST_STORE_URL_MAX_LENGTH = 300;

/** Launch emails sent per admin request; the admin repeats for the rest. */
export const WAITLIST_LAUNCH_BATCH_SIZE = 25;

/** A store address with or without the scheme, e.g. `mystore.com/shop`. */
const STORE_URL =
  /^(https?:\/\/)?[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)*\.\p{L}{2,}(:\d+)?(\/\S*)?$/iu;

export const joinWaitlistSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  storeUrl: z
    .string()
    .trim()
    .max(WAITLIST_STORE_URL_MAX_LENGTH)
    .regex(STORE_URL),
  platform: z.enum(WAITLIST_PLATFORMS),
  heardFrom: z.enum(HEARD_FROM_OPTIONS).optional(),
  // Explicit consent to the waitlist emails; unticked fails validation.
  consent: z.literal(true),
});

export type JoinWaitlistInput = z.infer<typeof joinWaitlistSchema>;

export const getWaitlistResponseSchema = z.object({
  entries: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      storeUrl: z.string(),
      platform: z.string(),
      heardFrom: z.string().nullable(),
      partnerCode: z.string().nullable(),
      utmSource: z.string().nullable(),
      utmCampaign: z.string().nullable(),
      createdAt: z.coerce.date(),
      confirmedAt: z.coerce.date().nullable(),
      invitedAt: z.coerce.date().nullable(),
      launchEmailedAt: z.coerce.date().nullable(),
    }),
  ),
  total: z.number(),
  confirmed: z.number(),
  launchPending: z.number(),
  /** The launch email cannot be sent while this is on (#1141). */
  isInviteOnly: z.boolean(),
});

export type GetWaitlistResponse = z.infer<typeof getWaitlistResponseSchema>;

export const sendWaitlistLaunchResponseSchema = z.object({
  sent: z.number(),
  failed: z.number(),
  remaining: z.number(),
});

export type SendWaitlistLaunchResponse = z.infer<
  typeof sendWaitlistLaunchResponseSchema
>;
