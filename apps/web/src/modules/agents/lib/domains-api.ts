import * as z from "zod";

import { api } from "~/lib/api/client";

/** The agent's allowed domains (Deploy page and the wizard's go-live step). */
const domainsSchema = z.object({
  domains: z.array(z.object({ id: z.string(), domain: z.string() })),
});

export type AllowedDomains = z.infer<typeof domainsSchema>;

export type DomainErrorKey =
  | "domainExists"
  | "domainLimit"
  | "domainForbidden"
  | "domainInvalid"
  | "domainError";

export class DomainRequestError extends Error {
  constructor(readonly key: DomainErrorKey) {
    super(key);
  }
}

export const agentDomainsKey = (orgId: string, agentId: string) => [
  "agent-domains",
  orgId,
  agentId,
];

/** Typed client calls (#97). */
const domains = () => api.organizations[":id"].agents[":agentId"].domains;

export async function fetchAgentDomains(
  orgId: string,
  agentId: string,
): Promise<AllowedDomains> {
  const res = await domains().$get({ param: { id: orgId, agentId } });
  if (!res.ok) throw new Error(`Failed to load domains (${res.status})`);
  return domainsSchema.parse(await res.json());
}

/** Adds one domain; failures carry the translation key for their message. */
export async function addAgentDomain(
  orgId: string,
  agentId: string,
  domain: string,
): Promise<void> {
  const res = await domains().$post({
    param: { id: orgId, agentId },
    json: { domain },
  });
  if (res.ok) return;
  // Error statuses come from middleware, outside the route's typed responses.
  const status: number = res.status;
  throw new DomainRequestError(
    status === 409
      ? "domainExists"
      : status === 400
        ? "domainLimit"
        : status === 403
          ? "domainForbidden"
          : status === 422
            ? "domainInvalid"
            : "domainError",
  );
}

/** Removes one domain; failures carry the translation key for their message. */
export async function removeAgentDomain(
  orgId: string,
  agentId: string,
  domainId: string,
): Promise<void> {
  const res = await domains()[":domainId"].$delete({
    param: { id: orgId, agentId, domainId },
  });
  if (res.ok) return;
  throw new DomainRequestError(
    res.status === 403 ? "domainForbidden" : "domainError",
  );
}
