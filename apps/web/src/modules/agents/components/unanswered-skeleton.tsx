"use client";

import { useTranslation } from "@workspace/i18n";

import { Bone } from "~/modules/common/states/skeletons";

/** The page while it loads: the first question open, as it will be. */
export function UnansweredSkeleton() {
  const { t } = useTranslation("common");
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <UnansweredShape />
    </div>
  );
}

export function UnansweredShape() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="flex h-5.25 items-center">
        <Bone className="h-3 w-4/5 max-w-md rounded-full" />
      </div>
      <div className="bg-card rounded-xl border">
        {["w-3/5", "w-2/5", "w-1/2"].map((width, index) => (
          <div key={width} className="px-4.25 not-last:border-b">
            <div className="flex min-h-16 flex-col justify-center gap-2.5 md:min-h-14">
              <Bone className={`${width} h-3 max-w-sm rounded-full`} />
              <Bone className="h-3 w-32 rounded-full" />
            </div>
            {index === 0 ? (
              <div className="flex max-w-2xl flex-col gap-3 pt-4 pb-4">
                <Bone className="mb-1 h-3 w-20 rounded-full" />
                <Bone className="h-24 rounded-md" />
                <div className="flex gap-2 max-sm:*:flex-1">
                  <Bone className="h-9 w-28 rounded-md max-md:h-11" />
                  <Bone className="h-9 w-20 rounded-md max-md:h-11" />
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
