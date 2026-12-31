"use client";

import { parseAsString, useQueryState } from "nuqs";
import { useEffect } from "react";

import { Icons } from "@workspace/ui-web/icons";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@workspace/ui-web/tabs";

import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { TurboLink } from "~/modules/common/turbo-link";

import { ACTION_BESIDE_TITLE } from "./phone";

/** The top of a user's or a workspace's page, with the way back to its list. */
export function RecordHeader({
  backHref,
  backLabel,
  isMenuOnly = false,
  ...header
}: React.ComponentProps<typeof PageHeader> & {
  backHref: string;
  backLabel: string;
  /** The "..." is the only action: on a phone it stands beside the name. */
  isMenuOnly?: boolean;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <TurboLink
        href={backHref}
        className="text-muted-foreground hover:text-foreground focus-visible:outline-ring flex w-fit items-center gap-1 rounded-sm text-sm focus-visible:outline-2 focus-visible:outline-solid max-md:min-h-11"
      >
        <Icons.ChevronLeft aria-hidden className="size-4 rtl:-scale-x-100" />
        {backLabel}
      </TurboLink>
      <PageHeader
        className={isMenuOnly ? ACTION_BESIDE_TITLE : undefined}
        {...header}
      />
    </div>
  );
}

/** The lists on one side, what is known about the record on the other. */
export function RecordLayout({
  aside,
  children,
}: {
  aside: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="grid w-full gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
      <aside className="flex min-w-0 flex-col gap-4 lg:order-2">{aside}</aside>
      <div className="min-w-0 lg:order-1">{children}</div>
    </div>
  );
}

export function Panel({
  title,
  action,
  children,
  ...props
}: Omit<React.ComponentProps<"section">, "title"> & {
  title: string;
  action?: React.ReactNode;
}) {
  return (
    <section
      className="bg-card text-card-foreground flex min-w-0 flex-col gap-3 rounded-xl border p-4"
      {...props}
    >
      <div className="flex min-h-9 items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

interface RecordTab {
  id: string;
  label: string;
  content: React.ReactNode;
}

/**
 * The open tab lives in the URL (`?tab=`), and only it loads its lists.
 * An old `#anchor` link opens the tab that holds it.
 */
export function RecordTabs({
  label,
  tabs,
  anchors = {},
}: {
  label: string;
  tabs: readonly RecordTab[];
  anchors?: Readonly<Record<string, string>>;
}) {
  const [tab, setTab] = useQueryState("tab", parseAsString);
  const open = tabs.find(({ id }) => id === tab)?.id ?? tabs[0]?.id;

  useEffect(() => {
    const hash = window.location.hash.slice(1);
    const target = anchors[hash];
    if (!target) return;
    void setTab(target).then(() =>
      requestAnimationFrame(() =>
        document.getElementById(hash)?.scrollIntoView(),
      ),
    );
    // Once, for the link that brought the person here.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Tabs
      value={open}
      onValueChange={(value) => void setTab(String(value))}
      className="gap-4"
    >
      <TabsList
        variant="line"
        aria-label={label}
        className="w-full justify-start overflow-x-auto overflow-y-hidden group-data-horizontal/tabs:max-md:h-11"
      >
        {tabs.map(({ id, label }) => (
          <TabsTrigger
            key={id}
            value={id}
            // Its underline lies on the row's own line.
            className="group-data-[variant=line]/tabs-list:h-full group-data-[variant=line]/tabs-list:hover:bg-transparent"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map(({ id, content }) => (
        <TabsContent key={id} value={id} className="flex flex-col gap-6">
          {content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
