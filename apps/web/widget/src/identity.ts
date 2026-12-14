/**
 * Signed website user (issue #514). The site signs its user id on its own
 * server (HMAC-SHA256 with the workspace secret) and passes both to the
 * embed; every conversation request carries them. A conversation verified
 * as one user answers 409 `widget.identity_mismatch` to anyone else (another
 * user, or a logged-out visitor), and the widget then starts afresh.
 */
export interface IdentityInput {
  userId?: unknown;
  signature?: unknown;
}

const text = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : null;

export function identityHeaders(
  input: IdentityInput | undefined,
): Record<string, string> {
  const userId = text(input?.userId);
  const signature = text(input?.signature);
  return userId && signature
    ? {
        // Percent-encoded: header values must be Latin-1, user ids may not be.
        "X-Widget-User-Id": encodeURIComponent(userId),
        "X-Widget-User-Signature": signature,
      }
    : {};
}

export async function isIdentityMismatch(res: Response): Promise<boolean> {
  if (res.status !== 409) return false;
  const body: unknown = await res
    .clone()
    .json()
    .catch(() => null);
  return (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    body.code === "widget.identity_mismatch"
  );
}

/**
 * The site's current identity, re-read before each request: a single-page
 * site can log out or switch accounts without reloading. `refresh` is true
 * when it changed, so the widget drops the old user's conversation first.
 */
export function trackIdentity(read: () => IdentityInput | undefined) {
  let headers = identityHeaders(read());
  let key = JSON.stringify(headers);
  return {
    headers: () => headers,
    refresh(): boolean {
      const next = identityHeaders(read());
      const nextKey = JSON.stringify(next);
      if (nextKey === key) return false;
      headers = next;
      key = nextKey;
      return true;
    },
  };
}
