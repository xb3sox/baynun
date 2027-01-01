"use client";

import { cn } from "@workspace/ui";
import { Tabs, TabsList, TabsTrigger } from "@workspace/ui-web/tabs";

import { Bone } from "~/modules/common/states/skeletons";

export interface SectionTab<T extends string> {
  readonly id: T;
  readonly label: string;
}

/** On a phone its line runs from edge to edge, like the lists below it. */
const TAB_ROW =
  "w-full gap-6 max-sm:gap-4 max-[22rem]:gap-2 max-md:-mx-4 max-md:w-auto max-md:px-4 sm:max-md:-mx-6 sm:max-md:px-6";

/**
 * The sections of one settings page, as on Settings → Team. Its children are
 * the `TabsContent` panels.
 */
export function SectionTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
  children,
}: {
  readonly tabs: readonly SectionTab<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  /** Names the row for screen readers. */
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next: T) => onChange(next)}
      className="w-full min-w-0 gap-4"
    >
      <TabsList
        variant="line"
        aria-label={label}
        className={cn(
          TAB_ROW,
          "justify-start group-data-horizontal/tabs:max-md:h-11",
        )}
      >
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className="group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:px-0 group-data-[variant=line]/tabs-list:hover:bg-transparent max-sm:before:absolute max-sm:before:-inset-x-2 max-sm:before:inset-y-0 max-[22rem]:before:-inset-x-1"
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {children}
    </Tabs>
  );
}

/** A bar over a text that is already known: the text holds its room. */
export function TextBone({ children }: { readonly children: string }) {
  return (
    <div className="relative w-fit">
      <span className="invisible">{children}</span>
      <Bone className="absolute start-0 top-1 h-3 w-full rounded-full" />
    </div>
  );
}

export function SectionTabsSkeleton({
  labels,
}: {
  readonly labels: readonly string[];
}) {
  return (
    <div
      aria-hidden
      className={cn(TAB_ROW, "flex h-10 items-center border-b max-md:h-11")}
    >
      {labels.map((label) => (
        <div key={label} className="text-sm font-medium">
          <TextBone>{label}</TextBone>
        </div>
      ))}
    </div>
  );
}
