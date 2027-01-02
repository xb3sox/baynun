import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Card } from "@workspace/ui-web/card";

import { Bone } from "~/modules/common/states/skeletons";

import { CONTACT_GRID, CONTACT_MAIN, CONTACT_PANEL } from "./contact-layout";

/** The contact page before the contact is known: same columns, same rows. */
export function ContactSkeleton() {
  const { t } = useTranslation("dashboard");
  return (
    <div role="status" className="flex w-full min-w-0 flex-col gap-6">
      <span className="sr-only">{t("contacts.detail.loading")}</span>
      <Bone className="my-1 h-4 w-28 rounded-full" />
      <HeaderBones />
      <div aria-hidden className={CONTACT_GRID}>
        <Card
          className={cn(
            CONTACT_PANEL,
            "p-4 shadow-none max-md:pt-1.5 lg:rounded-b-xl",
          )}
        >
          <HeadingBone />
          {["w-2/5", "w-3/5"].map((width) => (
            <div
              key={width}
              className="flex min-h-8 items-center gap-2 max-md:min-h-11"
            >
              <Bone className="size-4 rounded" />
              <Bone className={cn("h-3 rounded-full", width)} />
            </div>
          ))}
        </Card>
        <div className={CONTACT_MAIN}>
          <div>
            <HeadingBone />
            <RowBones count={3} />
          </div>
          <div>
            <HeadingBone />
            <Bone className="mt-1 h-9 rounded-md max-md:h-11" />
          </div>
          <div>
            <HeadingBone />
            <RowBones count={1} />
          </div>
        </div>
      </div>
    </div>
  );
}

/** The picture, the name and its date, then the button before the "...". */
function HeaderBones() {
  return (
    <div
      aria-hidden
      className="flex flex-col gap-4 sm:flex-row sm:justify-between"
    >
      <div className="flex gap-3">
        <Bone className="size-11 shrink-0 rounded-full" />
        <div className="flex flex-col gap-1">
          <div className="flex h-7 items-center sm:h-8">
            <Bone className="h-5 w-40 rounded-full" />
          </div>
          <div className="flex h-5 items-center">
            <Bone className="h-3 w-32 rounded-full" />
          </div>
        </div>
      </div>
      <Bone className="h-11 rounded-md sm:me-10 sm:w-36 md:mt-1 md:h-9" />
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

function RowBones({ count }: { count: number }) {
  return (
    <div className="mt-1 divide-y">
      {Array.from({ length: count }, (_, row) => (
        <div
          key={row}
          className="flex min-h-14 items-center justify-between gap-6 @2xl:min-h-12"
        >
          <Bone
            className={cn("h-3 rounded-full", row % 2 ? "w-1/3" : "w-1/2")}
          />
          <Bone className="h-3 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
