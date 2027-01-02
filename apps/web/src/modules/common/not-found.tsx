import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

export async function NotFound({ locale }: { locale?: string } = {}) {
  const { t } = await getTranslation({ ns: "common", locale });

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 py-10 text-center">
      <div className="flex max-w-md flex-col gap-1">
        <h1 className="text-xl font-semibold text-balance">
          {t("error.notFound")}
        </h1>
        <p className="text-muted-foreground text-sm text-pretty">
          {t("error.resourceDoesNotExist")}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <TurboLink href={pathsConfig.index} className={buttonVariants()}>
          {t("goBackHome")}
        </TurboLink>
        <TurboLink
          href={pathsConfig.marketing.docs.index}
          className={buttonVariants({ variant: "outline" })}
        >
          {t("helpGuides")}
        </TurboLink>
      </div>
    </div>
  );
}
