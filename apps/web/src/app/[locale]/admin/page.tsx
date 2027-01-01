import { Suspense } from "react";

import { getTranslation } from "~/lib/i18n";
import { getMetadata } from "~/lib/metadata";
import { HomeSkeleton, HomeView } from "~/modules/admin/home/home-view";
import { PageHeader } from "~/modules/common/layout/dashboard/page-header";

export const generateMetadata = getMetadata({
  title: "admin:home.header.title",
  description: "admin:home.header.description",
});

export default async function AdminPage() {
  const { t } = await getTranslation({ ns: ["common", "admin"] });

  return (
    <>
      <PageHeader
        title={t("admin:home.header.title")}
        description={t("admin:home.header.description")}
      />
      <Suspense fallback={<HomeSkeleton label={t("common:loading")} />}>
        <HomeView />
      </Suspense>
    </>
  );
}
