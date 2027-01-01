"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { Bone } from "~/modules/common/states/skeletons";

import { MISSION_STEPS } from "../../lib/missions";
import { SETUP_CARD, SETUP_ROW } from "./setup-layout";

/** The first question open, the others by name: as the page starts. */
export function MissionSetupSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status" className="flex w-full min-w-0 flex-col gap-6">
      <span className="sr-only">{t("records.loading")}</span>
      <div className="flex flex-col gap-2">
        <Bone className="h-6 w-20" />
        <Bone className="h-8 w-40" />
      </div>
      <div className="flex flex-col gap-2">
        <Bone className="h-5 w-full md:hidden" />
        <div className={SETUP_CARD}>
          {MISSION_STEPS.map((step, index) => (
            <div
              key={step}
              className={cn("flex", SETUP_ROW, index > 0 && "max-md:hidden")}
            >
              <Bone className="size-6 rounded-full max-md:hidden" />
              <div className="flex min-w-0 flex-1 flex-col gap-5">
                <Bone className={index === 0 ? "h-6 w-56" : "h-6 w-28"} />
                {index === 0 ? <OpenStep /> : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function OpenStep() {
  return (
    <>
      {["h-20", "h-9 max-md:h-11"].map((control) => (
        <div key={control} className="flex flex-col gap-2">
          <Bone className="h-4 w-24" />
          <Bone className={cn("w-full rounded-md", control)} />
          <Bone className="h-4 w-52" />
        </div>
      ))}
      <Bone className="h-9 w-24 rounded-md max-md:h-11 max-md:w-full" />
    </>
  );
}
