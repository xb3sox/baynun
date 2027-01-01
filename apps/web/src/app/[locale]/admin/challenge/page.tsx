import { Suspense } from "react";

import { buttonVariants } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { ChallengeView } from "~/modules/admin/challenge/challenge-view";
import { CARD_SKELETON } from "~/modules/admin/users/table/phone";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";
import { Bone, RecordsSkeleton } from "~/modules/common/states/skeletons";
import { TurboLink } from "~/modules/common/turbo-link";

export const generateMetadata = getMetadata({
  title: "admin:challenge.header.title",
  description: "admin:challenge.header.description",
});

export default async function ChallengeAdminPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ t }, { published }] = await Promise.all([
    getTranslation({ ns: ["common", "admin"] }),
    props.searchParams,
  ]);

  return (
    <>
      <PageHeader
        className="w-full"
        title={t("admin:challenge.header.title")}
        description={t("admin:challenge.header.description")}
        actions={
          <TurboLink
            href={pathsConfig.marketing.challenge}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("admin:challenge.publicPage")}
            <Icons.ArrowUpRight className="rtl:-scale-x-100" aria-hidden />
          </TurboLink>
        }
      />
      <Suspense
        fallback={
          <div role="status" className="flex w-full flex-col gap-3">
            <span className="sr-only">{t("common:loading")}</span>
            <Bone className="h-9 w-48" />
            <RecordsSkeleton
              className={CARD_SKELETON}
              columns="8rem minmax(0,1fr) minmax(0,1.4fr) 11rem"
              cells={4}
            />
          </div>
        }
      >
        <ChallengeView isPublished={published === "true"} />
      </Suspense>
    </>
  );
}
