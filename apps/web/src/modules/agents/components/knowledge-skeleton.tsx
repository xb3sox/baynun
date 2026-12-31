"use client";

import { usePathname } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";

import { Bone } from "~/modules/common/states/skeletons";

import { UnansweredShape } from "./unanswered-skeleton";

/** Name first; the states and the dates line up at the end. */
export const SOURCE_COLUMNS = "minmax(0,1fr) 10.5rem 7.5rem 1rem";

const CONTROL = "h-9 rounded-md max-md:h-11";

/** The page while it loads: the same line of controls, columns and rows. */
export function KnowledgeSkeleton() {
  const { t } = useTranslation("common");
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{t("loading")}</span>
      <KnowledgeShape />
    </div>
  );
}

/** For the agent's loading page, which stands in for both pages of the tab. */
export function KnowledgeTabShape() {
  const isUnanswered = usePathname().endsWith("/unanswered");
  return isUnanswered ? <UnansweredShape /> : <KnowledgeShape />;
}

function KnowledgeShape() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="flex gap-2">
        <div className="flex flex-1 items-center gap-2 md:justify-between">
          <Bone className={`${CONTROL} flex-1 md:max-w-80`} />
          <Bone className={`${CONTROL} w-22 max-md:w-11`} />
        </div>
        <Bone className={`${CONTROL} w-32 max-md:w-11`} />
      </div>
      <div>
        <RecordList
          columns={SOURCE_COLUMNS}
          isLastAtEnd
          headers={["w-12", "w-10", "w-14"].map((width) => (
            <Bone key={width} className={`${width} ms-0 inline-block h-2.5`} />
          ))}
        >
          {["w-3/5", "w-2/5", "w-1/2"].map((width) => (
            <RecordRow key={width} className="max-md:min-h-16 md:min-h-14">
              <div className="flex min-w-0 items-start gap-3">
                <Bone className="mt-0.5 size-4 shrink-0 rounded" />
                <div className="flex min-w-0 flex-1 flex-col gap-2 py-1">
                  <Bone className={`${width} h-3 rounded-full`} />
                  <Bone className="h-3 w-24 rounded-full" />
                </div>
              </div>
              <RecordCell>
                <Bone className="h-3 w-14 rounded-full" />
              </RecordCell>
              <RecordCell phone="end" className="max-md:self-start">
                <Bone className="inline-block h-3 w-16 rounded-full" />
              </RecordCell>
              <RecordActions className="max-md:hidden" />
            </RecordRow>
          ))}
        </RecordList>
      </div>
    </div>
  );
}
