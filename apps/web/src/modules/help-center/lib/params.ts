/**
 * A route segment as text. Next may hand a non-Latin segment (an Arabic
 * slug) over still percent-encoded; a malformed one is kept as it is.
 */
export const fromRouteParam = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * A slug as one encoded path segment for the API client, which inserts
 * params into the path as given, so a "/" can never reach another route.
 * "." and ".." (in any encoding) are dot segments a URL resolves away:
 * those are refused (null).
 */
export const toPathParam = (value: string): string | null => {
  const text = fromRouteParam(value);
  if (text === "" || text === "." || text === "..") return null;
  return encodeURIComponent(text);
};

/** The first value of a search param, trimmed; undefined when empty. */
export const firstSearchValue = (
  value: string | string[] | undefined,
): string | undefined => {
  const first = (Array.isArray(value) ? value[0] : value)?.trim();
  return first ? first : undefined;
};

/** The hosted chat of the agent that answers for a help center. */
export const supportChatPath = (
  workspaceSlug: string,
  agentSlug: string,
): string =>
  `/chat/${encodeURIComponent(workspaceSlug)}/${encodeURIComponent(agentSlug)}`;
