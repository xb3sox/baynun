export function matchesAllowedDomain(
  pattern: string,
  host: string,
  hostnameWithoutPort: string | null,
): boolean {
  const normalized = pattern.trim().toLowerCase();
  if (!normalized) return false;

  if (normalized.startsWith("*.")) {
    const suffix = normalized.slice(2);
    if (!suffix) return false;
    return (
      host === suffix ||
      host.endsWith(`.${suffix}`) ||
      (hostnameWithoutPort !== null &&
        (hostnameWithoutPort === suffix ||
          hostnameWithoutPort.endsWith(`.${suffix}`)))
    );
  }

  return (
    normalized === host ||
    (hostnameWithoutPort !== null && normalized === hostnameWithoutPort)
  );
}

/** True when an embedding origin still matches one of the allowlist entries. */
export function isOriginAllowlisted(
  origin: string,
  domains: readonly string[],
): boolean {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(origin);
  } catch {
    return false;
  }
  const host = parsedUrl.host.toLowerCase();
  const hostnameWithoutPort =
    parsedUrl.port.length > 0 ? null : parsedUrl.hostname.toLowerCase();
  return domains.some((domain) =>
    matchesAllowedDomain(domain, host, hostnameWithoutPort),
  );
}
