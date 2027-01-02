/** The sections of Settings → Automation: `?tab=macros`. */
export const AUTOMATION_TABS = ["rules", "macros"] as const;

export type AutomationTab = (typeof AUTOMATION_TABS)[number];

/** The tab an address names, or the first one. */
export const automationTabOf = (value: string | null): AutomationTab =>
  AUTOMATION_TABS.find((tab) => tab === value) ?? "rules";
