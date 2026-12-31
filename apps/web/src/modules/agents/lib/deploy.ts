/** Mirrors addAllowedDomainSchema in packages/api agents/router.ts. */
const DOMAIN_PATTERN =
  /^(localhost(:[0-9]{1,5})?|(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:[0-9]{1,5})?)$/;

/** Accepts what people paste (a full URL, trailing slash) and returns a bare host. */
export function normalizeDomainInput(raw: string): string {
  const value = raw.trim().toLowerCase();
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) {
    try {
      // URL.host drops default ports, matching what browsers send as Origin.
      return new URL(value).host;
    } catch {
      return value;
    }
  }
  return value.replace(/[/?#].*$/, "");
}

export function isValidDomain(domain: string): boolean {
  return (
    domain.length > 0 && domain.length <= 253 && DOMAIN_PATTERN.test(domain)
  );
}

/**
 * The host to allow for the website the agent read (exactly that host:
 * `www.` and other subdomains are separate entries), or null when it can't
 * be allowed as is.
 */
export function siteDomain(site: string | null | undefined): string | null {
  if (!site) return null;
  const domain = normalizeDomainInput(site);
  return isValidDomain(domain) ? domain : null;
}

/**
 * Whether an entry of the allowlist already lets this host embed the widget.
 * Mirrors the widget's origin check: a port is part of the host, so
 * `example.com` does not cover `example.com:8443`.
 */
export function isDomainAllowed(
  allowed: readonly string[],
  domain: string,
): boolean {
  return allowed.some((entry) => {
    const pattern = entry.trim().toLowerCase();
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      return (
        suffix !== "" && (domain === suffix || domain.endsWith(`.${suffix}`))
      );
    }
    return pattern === domain;
  });
}

/**
 * The go-live step's "allowed" state. The host this page saved counts until a
 * list loaded after the save says otherwise (so a failed reload still shows
 * it, and a teammate removing it later shows the button again).
 */
export function isSiteDomainAllowed({
  domain,
  saved,
  allowed,
  allowedAt,
}: {
  domain: string;
  /** The host this page saved and when (ms). */
  saved: { domain: string; at: number } | null;
  allowed: readonly string[] | undefined;
  /** When `allowed` was loaded (ms; 0 when never). */
  allowedAt: number;
}): boolean {
  if (saved?.domain === domain && allowedAt < saved.at) return true;
  return !!allowed && isDomainAllowed(allowed, domain);
}

/**
 * The tag widget.js reads: `data-agent-id` on its own script element.
 * `defer` (not `async`) because the widget appends to document.body on load.
 */
export function buildEmbedSnippet(origin: string, agentId: string): string {
  return [
    "<script",
    `  src="${origin}/widget.js"`,
    `  data-agent-id="${agentId}"`,
    "  defer",
    "></script>",
  ].join("\n");
}

export function buildHostedChatUrl(
  origin: string,
  locale: string,
  workspaceSlug: string,
  agentSlug: string,
): string {
  return `${origin}/${locale}/chat/${workspaceSlug}/${agentSlug}`;
}

/** Where an agent can go live, in the Deploy stepper's order. */
export const DEPLOY_CHANNELS = ["website", "link", "whatsapp"] as const;
export type DeployChannel = (typeof DEPLOY_CHANNELS)[number];

/** `#channels` (the old Channels tab's link) opens WhatsApp. */
export function deployChannelFromHash(hash: string): DeployChannel {
  return hash === "#channels" ? "whatsapp" : "website";
}

/** The Deploy page's tabs, in order: `?tab=`. */
export const DEPLOY_TABS = ["install", "appearance", "access"] as const;
export type DeployTab = (typeof DEPLOY_TABS)[number];

type StepState = "done" | "current" | "later";

/**
 * Address, code, check. Nothing tells us that the code was pasted, only that
 * the widget was seen, so the code is done together with the check.
 */
export function websiteSteps({
  hasAddress,
  isSeen,
}: {
  hasAddress: boolean;
  isSeen: boolean;
}): readonly [StepState, StepState, StepState] {
  if (!hasAddress) return ["current", "later", "later"];
  return isSeen ? ["done", "done", "done"] : ["done", "current", "later"];
}

/** Clipboard API first; a hidden textarea + execCommand where it is blocked. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or insecure context: fall through to the fallback.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
