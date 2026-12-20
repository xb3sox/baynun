import { appConfig } from "~/config/app";
import { claims } from "~/config/claims";
import { API_REQUESTS_PER_MINUTE, buildLlmsTxt } from "~/lib/machine-readable";

export const dynamic = "force-static";

/** What Baynun is, its plans and limits, for AI assistants (#591). */
export function GET(): Response {
  return new Response(
    buildLlmsTxt({
      baseUrl: appConfig.url,
      appName: appConfig.name,
      pricesPublished: claims.pricesPublished,
      paymentsLive: claims.paymentsLive,
      apiRequestsPerMinute: API_REQUESTS_PER_MINUTE,
    }),
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
}
