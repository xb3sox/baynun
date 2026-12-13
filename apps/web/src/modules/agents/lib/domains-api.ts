import * as z from "zod";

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

export const agentDomainsUrl = (orgId: string, agentId: string) =>
  `/api/organizations/${orgId}/agents/${agentId}/domains`;

export async function fetchAgentDomains(
  orgId: string,
  agentId: string,
): Promise<AllowedDomains> {
  const res = await fetch(agentDomainsUrl(orgId, agentId), {
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Failed to load domains (${res.status})`);
  return domainsSchema.parse(await res.json());
}

/** Adds one domain; failures carry the translation key for their message. */
export async function addAgentDomain(
  orgId: string,
  agentId: string,
  domain: string,
): Promise<void> {
  const res = await fetch(agentDomainsUrl(orgId, agentId), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ domain }),
  });
  if (res.ok) return;
  throw new DomainRequestError(
    res.status === 409
      ? "domainExists"
      : res.status === 400
        ? "domainLimit"
        : res.status === 403
          ? "domainForbidden"
          : res.status === 422
            ? "domainInvalid"
            : "domainError",
  );
}
