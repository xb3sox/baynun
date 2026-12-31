import { getTranslation } from "~/lib/i18n";
import { HelpNotFound } from "~/modules/help-center/components/help-not-found";

export default async function HelpCenterNotFound() {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <HelpNotFound
      title={t("helpCenter.notFound.title")}
      description={t("helpCenter.notFound.description")}
    />
  );
}
