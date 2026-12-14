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
    ? { "X-Widget-User-Id": userId, "X-Widget-User-Signature": signature }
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
