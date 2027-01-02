"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Card } from "@workspace/ui-web/card";

import { Bone } from "~/modules/common/states/skeletons";

import { MissionContactsSkeleton } from "./mission-contacts";
import { MISSION_GRID, MISSION_MAIN, MISSION_RESULTS } from "./mission-layout";

/** The mission page before the mission is known: same columns, same rows. */
export function MissionSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status" className="flex w-full min-w-0 flex-col gap-6">
      <span className="sr-only">{t("records.loading")}</span>
      <div aria-hidden className="flex flex-col gap-2">
        <div className="flex h-6 items-center">
          <Bone className="h-3 w-20 rounded-full" />
        </div>
        <div className="flex h-7 items-center sm:h-8">
          <Bone className="h-5 w-56 rounded-full" />
        </div>
        <Bone className="h-3 w-64 rounded-full" />
        <Bone className="h-5 w-20 rounded-full" />
      </div>
      <div aria-hidden className={MISSION_GRID}>
        <Card
          className={cn(
            MISSION_RESULTS,
            "min-w-0 gap-3 p-4 shadow-none max-md:pt-1.5 lg:rounded-b-xl",
          )}
        >
          <HeadingBone />
          <div className="flex flex-col gap-3">
            <Bone className="h-4 w-48 rounded-full" />
            <Bone className="h-2 w-full rounded-full" />
          </div>
          <div className="grid gap-x-6 pt-1 max-lg:grid-cols-2">
            {Array.from({ length: 4 }, (_, index) => (
              <div
                key={index}
                className="flex min-h-8 items-center justify-between"
              >
                <Bone className="h-3 w-24 rounded-full" />
                <Bone className="h-3 w-4 rounded-full" />
              </div>
            ))}
          </div>
        </Card>
        <div className={MISSION_MAIN}>
          <div className="@container min-w-0">
            <HeadingBone />
            <div className="mt-2">
              <MissionContactsSkeleton />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function HeadingBone() {
  return (
    <div className="flex min-h-8 items-center max-md:min-h-11">
      <Bone className="h-3.5 w-28 rounded-full" />
    </div>
  );
}
