/**
 * The help center path (no locale prefix) of a workspace, or of one of its
 * published items (#520). Each slug is one encoded path segment.
 */
export const helpCenterPath = (
  workspaceSlug: string,
  articleSlug?: string,
): string => {
  const base = `/help/${encodeURIComponent(workspaceSlug)}`;
  return articleSlug ? `${base}/${encodeURIComponent(articleSlug)}` : base;
};
