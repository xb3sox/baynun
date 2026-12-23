"use client";

import { useState } from "react";

import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import type { TabEnter as TabEnterComponent } from "./tab-enter";
import type { ReactNode } from "react";

const REDUCED = "(prefers-reduced-motion: reduce)";

export interface FeatureTab {
  value: string;
  label: string;
  icon: ReactNode;
  panel: ReactNode;
}

/**
 * The landing's feature tabs (#279): Base UI tabs (arrow keys, Home/End,
 * RTL) over server-rendered product windows. Every panel is in the HTML
 * (inactive ones hidden), so the content does not depend on JavaScript.
 * motion/react runs only on a tab change: the new window fades and rises in
 * (TabEnter, loaded when the pointer or focus reaches the tabs, so it stays
 * out of the first load). Reduced motion swaps it with no animation
 * (`?motion=force` overrides that in development, for review).
 */
export function FeatureTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: readonly FeatureTab[];
}) {
  const [value, setValue] = useState(tabs[0]?.value);
  // Bumped per change: remounts the active window so its entrance replays.
  const [change, setChange] = useState(0);
  const [canMove, setCanMove] = useState(false);
  const [TabEnter, setTabEnter] = useState<typeof TabEnterComponent>();

  const loadEnter = () => {
    if (TabEnter || !canAnimate()) return;
    void import("./tab-enter").then((module) =>
      setTabEnter(() => module.TabEnter),
    );
  };

  const handleChange = (next: unknown) => {
    if (typeof next !== "string") return;
    loadEnter();
    setValue(next);
    setCanMove(canAnimate());
    setChange((count) => count + 1);
  };

  return (
    <Tabs value={value} onValueChange={handleChange} className="gap-6 sm:gap-8">
      <TabsList
        aria-label={label}
        onPointerEnter={loadEnter}
        onFocus={loadEnter}
        className="grid w-full grid-cols-2 self-center group-data-horizontal/tabs:h-auto sm:inline-flex sm:w-fit"
      >
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            className="min-h-11 px-2 whitespace-normal sm:px-4"
          >
            <span aria-hidden className="hidden sm:inline-flex">
              {tab.icon}
            </span>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => {
        const isActive = tab.value === value;
        return (
          <TabsContent
            key={tab.value}
            value={tab.value}
            keepMounted
            className="text-base"
          >
            {TabEnter ? (
              <TabEnter
                key={isActive ? change : "idle"}
                animate={isActive && change > 0 && canMove}
              >
                {tab.panel}
              </TabEnter>
            ) : (
              tab.panel
            )}
          </TabsContent>
        );
      })}
    </Tabs>
  );
}

const canAnimate = () => isForced() || !window.matchMedia(REDUCED).matches;

/** Dev-only review flag, as in ChatStage: never in production builds. */
const isForced = () =>
  process.env.NODE_ENV !== "production" &&
  new URLSearchParams(window.location.search).get("motion") === "force";
