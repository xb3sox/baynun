"use client";

import { usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import {
  AnalyticsSkeleton,
  TeamPerformanceSkeleton,
} from "~/modules/analytics/components/analytics-skeleton";
import { SettingsFrame } from "~/modules/common/layout/dashboard/settings-tabs";
import { ContactsSkeleton } from "~/modules/contacts/components/contacts-skeleton";
import { SettingsNavSkeleton } from "~/modules/organization/settings/settings-nav";
import { HomeSkeleton } from "~/modules/overview/components/home-skeleton";

import { pageShape } from "./page-shape";
import {
  Bone,
  ConversationsSkeleton,
  DetailsSkeleton,
  FieldsSkeleton,
  HeaderSkeleton,
  RecordsSkeleton,
  SettingsSkeleton,
  ToolbarSkeleton,
} from "./skeletons";

/**
 * `loading.tsx` bodies for the dashboard: each one has the shape of the page
 * it stands in for, inside one status region with a localized screen-reader
 * label.
 */
const SHAPES = {
  home: () => <HomeSkeleton />,
  analytics: () => <AnalyticsSkeleton />,
  teamPerformance: () => <TeamPerformanceSkeleton />,
  /** A list with search and filter: contacts, leads. */
  list: () => <ListShape />,
  leads: () => <ListShape />,
  appointments: () => <ListShape rows={6} />,
  /** A short list with a "New" button: agents, missions. */
  agents: () => (
    <>
      <HeaderSkeleton action />
      <RecordsSkeleton rows={4} />
    </>
  ),
  /** One contact, one mission: its story, and its details beside it. */
  record: () => <RecordShape />,
  /** Questions one under the other: a new mission, an agent's settings. */
  form: () => (
    <>
      <HeaderSkeleton />
      <div className="w-full max-w-2xl">
        <FieldsSkeleton fields={4} tall />
      </div>
    </>
  ),
  inbox: () => <InboxShape />,
  settings: () => <SettingsSkeleton />,
  /** A settings page inside its frame, which already lists the sections. */
  settingsSection: () => <SettingsSectionShape />,
  /** The same page with its frame, before the frame itself is there. */
  settingsPage: () => (
    <SettingsFrame nav={<SettingsNavSkeleton />}>
      <SettingsSectionShape />
    </SettingsFrame>
  ),
  /** One agent: its name and its tabs. */
  agent: () => <AgentShape />,
  /** The workspaces a person can open. */
  workspaces: () => (
    <>
      <HeaderSkeleton />
      <RecordsSkeleton
        avatar
        header={false}
        rows={3}
        cells={2}
        columns="minmax(0,1fr) 3rem"
      />
    </>
  ),
} as const;

/**
 * Shapes that stand above other pages. Next.js shows a parent's `loading.tsx`
 * on the way into any page below it, so these draw the page the address names.
 */
const PARENTS: ReadonlySet<SegmentShape> = new Set<SegmentShape>([
  "page",
  "home",
  "agents",
]);

type SegmentShape = keyof typeof SHAPES | "page";

export function SegmentLoading({ shape }: { shape: SegmentShape }) {
  const { t } = useTranslation("common");
  const pathname = usePathname();
  const named = PARENTS.has(shape) && pathname ? pageShape(pathname) : shape;

  // Its title and its own status are already there while the list loads.
  if (named === "contacts") return <ContactsSkeleton />;

  return (
    <div
      role="status"
      aria-busy="true"
      className="flex w-full min-w-0 flex-col gap-6"
    >
      <span className="sr-only">{t("loading")}</span>
      {SHAPES[named === "page" ? "home" : named]()}
    </div>
  );
}

function SettingsSectionShape() {
  return (
    <>
      <HeaderSkeleton />
      <SettingsSkeleton />
    </>
  );
}

const TAB_WIDTHS = ["w-10", "w-18", "w-18", "w-14"] as const;

/**
 * As tall as the agent's own header, which draws the same while the agent
 * loads. Nothing below it: a chat, a form and a list all stand there.
 */
function AgentShape() {
  return (
    <div className="flex w-full flex-col gap-4">
      <HeaderSkeleton avatar />
      <div
        aria-hidden
        className="flex h-10 w-full items-center gap-6 border-b max-md:h-11"
      >
        {TAB_WIDTHS.map((width, index) => (
          <Bone key={index} className={cn("h-3 rounded-full", width)} />
        ))}
      </div>
    </div>
  );
}

function ListShape({ rows }: { rows?: number }) {
  return (
    <>
      <HeaderSkeleton />
      <ToolbarSkeleton />
      <RecordsSkeleton avatar rows={rows} />
    </>
  );
}

function RecordShape() {
  return (
    <>
      <HeaderSkeleton avatar action />
      <div
        aria-hidden
        className="grid w-full gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]"
      >
        <div className="flex min-w-0 flex-col gap-8">
          {[3, 2].map((rows) => (
            <div key={rows} className="flex flex-col gap-3">
              <Bone className="h-3.5 w-28 rounded-full" />
              <div className="divide-y border-y">
                {Array.from({ length: rows }, (_, row) => (
                  <div
                    key={row}
                    className="flex min-h-12 items-center justify-between gap-6"
                  >
                    <Bone
                      className={cn(
                        "h-3 rounded-full",
                        row % 2 ? "w-1/3" : "w-1/2",
                      )}
                    />
                    <Bone className="h-3 w-16 rounded-full" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="bg-card h-fit rounded-xl border px-4 py-3 max-lg:order-first">
          <DetailsSkeleton rows={5} />
        </div>
      </div>
    </>
  );
}

/**
 * Edge to edge like the inbox itself: `data-inbox-root` drops the page's
 * padding, so nothing jumps. The conversation's side stays empty, as nothing
 * says yet whether one is open.
 */
function InboxShape() {
  return (
    <div
      data-inbox-root
      aria-hidden
      className="flex h-[calc(100dvh-var(--shell-top,0px))] min-h-80 w-full overflow-hidden md:h-[calc(100dvh-1rem-var(--shell-top,0px))]"
    >
      <div className="flex w-full flex-col lg:w-80 lg:border-e xl:w-86">
        <div className="flex flex-col px-3 pb-1">
          <div className="flex h-12 items-center justify-between">
            <Bone className="h-4 w-20 rounded-full" />
            <Bone className="size-6 rounded-md" />
          </div>
          <div className="flex h-11 items-center gap-2 max-md:h-13">
            <Bone className="h-9 flex-1 rounded-md max-md:h-11" />
            <Bone className="h-9 w-20 rounded-md max-md:h-11" />
          </div>
          <div className="flex h-10 items-center gap-5 px-1">
            <Bone className="h-3 w-12 rounded-full" />
            <Bone className="h-3 w-16 rounded-full" />
            <Bone className="h-3 w-10 rounded-full" />
          </div>
        </div>
        <ConversationsSkeleton rows={9} />
      </div>
    </div>
  );
}
