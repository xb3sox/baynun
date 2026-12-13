"use client";

import { createContext, use } from "react";

import type { ReactNode } from "react";

const SettingsTabsContext = createContext<ReactNode>(null);

/**
 * A settings layout hands its section tabs down here, so each page's
 * `SettingsHeading` shows them below the title (#292), as the agent pages do.
 */
export function SettingsTabsProvider({
  tabs,
  children,
}: {
  readonly tabs: ReactNode;
  readonly children: ReactNode;
}) {
  return <SettingsTabsContext value={tabs}>{children}</SettingsTabsContext>;
}

/** The section tabs of the enclosing settings layout; nothing outside one. */
export function SettingsTabsSlot() {
  return use(SettingsTabsContext);
}
