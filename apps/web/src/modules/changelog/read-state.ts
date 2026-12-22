/**
 * Unread state of the changelog for the in-app "What's new" dot. The time of
 * the user's last visit is kept in the browser, one key per user, so people
 * sharing a browser keep their own state.
 */
export const changelogSeenKey = (userId: string) =>
  `baynun:changelog-seen:${userId}`;

/** True when the newest entry is newer than the user's last visit. */
export const hasUnreadChangelog = (
  latestAt: string | null,
  seenAt: string | null,
) => {
  if (!latestAt) return false;

  const seen = seenAt ? Date.parse(seenAt) : Number.NaN;
  if (Number.isNaN(seen)) return true;

  return Date.parse(latestAt) > seen;
};
