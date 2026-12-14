/** A server read for a query's first paint; null on any failure (the client refetches). */
export const firstPaint = <T>(
  request: Promise<{ ok: boolean; json: () => Promise<T> }>,
): Promise<T | null> =>
  request.then((res) => (res.ok ? res.json() : null)).catch(() => null);
