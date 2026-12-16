import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import {
  API_REQUESTS_PER_MINUTE,
  buildPricingManifest,
} from "~/lib/machine-readable";

export const dynamic = "force-static";

/** Plans and limits for AI assistants (#591). */
export function GET(): Response {
  return Response.json(
    buildPricingManifest({
      baseUrl: appConfig.url,
      appName: appConfig.name,
      pricesPublished: claims.pricesPublished,
      paymentsLive: claims.paymentsLive,
      apiRequestsPerMinute: API_REQUESTS_PER_MINUTE,
    }),
    { headers: { "Access-Control-Allow-Origin": "*" } },
  );
}
