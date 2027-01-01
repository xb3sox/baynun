"use client";

import { useParams, usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import {
  Bone,
  FieldsSkeleton,
  RecordsSkeleton,
  SettingsSkeleton,
} from "~/modules/common/states/skeletons";

import { agentTabOf } from "../lib/playground";
import { VersionsSkeleton } from "./agent-releases-view";
import { DeploySkeleton } from "./deploy-skeleton";
import { KnowledgeTabShape } from "./knowledge-skeleton";

import type { AgentTab } from "../lib/playground";

/** What a page of the agent is made of, under the header that stays. */
const SHAPES: Record<AgentTab, () => React.ReactNode> = {
  test: () => <TestPageShape />,
  knowledge: () => <KnowledgeTabShape />,
  behaviour: () => <SettingsSkeleton sections={2} />,
  flows: () => <ListShape />,
  actions: () => <ListShape />,
  evals: () => <ListShape />,
  deploy: () => <DeploySkeleton />,
  releases: () => <VersionsShape />,
  settings: () => <SettingsSkeleton sections={2} />,
};

/** While a page of the agent loads: the shape of the page the address names. */
export function AgentPageSkeleton() {
  const { t } = useTranslation("common");
  const { agentId } = useParams<{ agentId: string }>();
  const tab = agentTabOf(usePathname(), agentId);
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn("w-full", tab === "test" && "h-full")}
    >
      <span className="sr-only">{t("loading")}</span>
      {SHAPES[tab]()}
    </div>
  );
}

/** The chat's own frame: its bar, no messages yet, and the box to write in. */
export function ChatSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("bg-card flex h-full min-h-0 flex-col", className)}
    >
      <div className="flex min-h-14 items-center border-b px-4">
        <Bone className="h-3 w-44 max-w-full rounded-full" />
      </div>
      <div className="flex-1" />
      <div className="mx-auto w-full max-w-180 px-3 pb-3">
        <Bone className="h-11.5 w-full rounded-lg" />
      </div>
    </div>
  );
}

function TestPageShape() {
  return (
    <div className="flex h-full min-h-0 w-full gap-6">
      <ChatSkeleton className="min-w-0 flex-1 rounded-xl border" />
      <div aria-hidden className="hidden w-80 shrink-0 lg:block">
        <div className="bg-card rounded-xl border p-4">
          <FieldsSkeleton fields={2} />
        </div>
      </div>
    </div>
  );
}

function ListShape() {
  return <RecordsSkeleton rows={5} />;
}

function VersionsShape() {
  return (
    <div className="flex w-full max-w-180 flex-col gap-4 md:pt-2">
      <Bone className="-mb-2 h-5 w-28 max-md:hidden" />
      <Bone className="h-6 w-32 max-md:hidden" />
      <VersionsSkeleton />
    </div>
  );
}
