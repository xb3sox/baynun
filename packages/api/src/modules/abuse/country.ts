/**
 * Widget access by visitor country (issue #515). The country comes only from
 * the header of the proxy TRUSTED_PROXY_PROVIDER names (Cloudflare
 * `cf-ipcountry`, Vercel `x-vercel-ip-country`); with `none` or `forwarded`
 * no header is trusted and the country is unknown. No GeoIP database.
 * An unknown country is allowed and logged.
 */
import * as z from "zod";

import { AGENT_COUNTRY_ACCESS_MODES } from "@workspace/db/schema";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { resolveTrustedProxyProvider } from "./rate-limiter";

import type { TrustedProxyProvider } from "./rate-limiter";
import type { AgentCountryAccess } from "@workspace/db/schema";

/** Translated by onError; widget clients match on it. */
export const COUNTRY_BLOCKED_CODE = "common:error.countryBlocked";

const COUNTRY_HEADER: Record<TrustedProxyProvider, string | null> = {
  cloudflare: "cf-ipcountry",
  vercel: "x-vercel-ip-country",
  forwarded: null,
  "gcp-lb": null,
  none: null,
};

/** Two letters, or Cloudflare's Tor marker. "XX" means no data. */
const PROXY_COUNTRY_PATTERN = /^(?:[A-Z]{2}|T1)$/;
const UNKNOWN_COUNTRY = "XX";

/** The owner's rule, as the agent PATCH accepts it. */
export const agentCountryAccessSchema = z
  .object({
    mode: z.enum(AGENT_COUNTRY_ACCESS_MODES),
    countries: z
      .array(
        z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^[A-Z]{2}$/, "Use two-letter country codes"),
      )
      .max(250)
      .transform((codes) => [...new Set(codes)]),
  })
  .refine((rule) => rule.mode === "off" || rule.countries.length > 0, {
    message: "Add at least one country",
    path: ["countries"],
  });

export type CountryAccessDecision = "allowed" | "blocked" | "unknown";

export function extractClientCountry(
  headers: Headers,
  options?: { provider?: TrustedProxyProvider },
): string | null {
  const header = COUNTRY_HEADER[resolveTrustedProxyProvider(options?.provider)];
  if (!header) return null;
  const value = headers.get(header)?.trim().toUpperCase() ?? "";
  if (!PROXY_COUNTRY_PATTERN.test(value) || value === UNKNOWN_COUNTRY) {
    return null;
  }
  return value;
}

/** Off, missing or empty: nothing to enforce. */
function hasCountryRule(
  access: AgentCountryAccess | null | undefined,
): access is AgentCountryAccess {
  return !!access && access.mode !== "off" && access.countries.length > 0;
}

export function decideCountryAccess(
  access: AgentCountryAccess | null | undefined,
  country: string | null,
): CountryAccessDecision {
  if (!hasCountryRule(access)) return "allowed";
  if (!country) return "unknown";
  const isListed = access.countries.includes(country);
  return (access.mode === "allow") === isListed ? "allowed" : "blocked";
}

const UNKNOWN_LOG_INTERVAL_MS = 60_000;
const MAX_UNKNOWN_LOG_KEYS = 1_000;
const unknownCountryLoggedAt = new Map<string, number>();

/** At most once a minute per agent, so an unset proxy cannot flood logs. */
function logUnknownCountry(input: {
  agentId: string;
  workspaceId: string;
  provider: TrustedProxyProvider;
  nowMs: number;
}) {
  const last = unknownCountryLoggedAt.get(input.agentId);
  if (last !== undefined && input.nowMs - last < UNKNOWN_LOG_INTERVAL_MS) {
    return;
  }
  unknownCountryLoggedAt.delete(input.agentId);
  if (unknownCountryLoggedAt.size >= MAX_UNKNOWN_LOG_KEYS) {
    const oldest = unknownCountryLoggedAt.keys().next().value;
    if (oldest !== undefined) unknownCountryLoggedAt.delete(oldest);
  }
  unknownCountryLoggedAt.set(input.agentId, input.nowMs);
  logger.warn(
    "Widget visitor country unknown; country rule not applied, request allowed",
    {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      provider: input.provider,
    },
  );
}

export function resetCountryLogForTest(): void {
  unknownCountryLoggedAt.clear();
}

/** Throws a translated 403 when the agent's rule refuses the visitor's country. */
export function assertCountryAllowed(input: {
  access: AgentCountryAccess | null | undefined;
  headers: Headers;
  workspaceId: string;
  agentId: string;
  provider?: TrustedProxyProvider;
  nowMs?: number;
}): void {
  if (!hasCountryRule(input.access)) return;
  const provider = resolveTrustedProxyProvider(input.provider);
  const country = extractClientCountry(input.headers, { provider });
  const decision = decideCountryAccess(input.access, country);
  if (decision === "unknown") {
    logUnknownCountry({
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      provider,
      nowMs: input.nowMs ?? Date.now(),
    });
    return;
  }
  if (decision === "blocked") {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: COUNTRY_BLOCKED_CODE,
    });
  }
}
