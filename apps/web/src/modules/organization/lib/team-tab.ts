/** The sections of Settings → Team, each with its own address: `?tab=teams`. */
export const TEAM_TABS = [
  "members",
  "invitations",
  "teams",
  "availability",
] as const;

export type TeamTab = (typeof TEAM_TABS)[number];

/**
 * The tab an address names. Members when it names none or an unknown one, and
 * when it names the invitations to someone who may not see them.
 */
export function teamTabOf(value: string | null, canInvite: boolean): TeamTab {
  const tab = TEAM_TABS.find((name) => name === value);
  if (!tab || (tab === "invitations" && !canInvite)) return "members";
  return tab;
}
