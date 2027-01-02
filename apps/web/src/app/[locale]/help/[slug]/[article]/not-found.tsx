import { getTranslation } from "~/lib/i18n";
import { BackToHelpCenter } from "~/modules/help-center/components/back-to-help-center";
import { HelpNotFound } from "~/modules/help-center/components/help-not-found";

export default async function HelpArticleNotFound() {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <HelpNotFound
      title={t("helpCenter.articleNotFound.title")}
      description={t("helpCenter.articleNotFound.description")}
    >
      <BackToHelpCenter label={t("helpCenter.back")} />
    </HelpNotFound>
  );
}
