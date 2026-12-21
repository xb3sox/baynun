import { buttonVariants } from "@workspace/ui-web/button";

import { pathsConfig } from "~/config/paths";
import { getTranslation } from "~/lib/i18n";
import { TurboLink } from "~/modules/common/turbo-link";

export async function NotFound({ locale }: { locale?: string } = {}) {
  const { t } = await getTranslation({ ns: "common", locale });

  return (
    <div className="mx-auto flex max-w-xl flex-1 flex-col items-center justify-center gap-8">
      <div className="flex flex-col items-center justify-center gap-4">
        <h1 className="text-center text-4xl font-semibold">
          {t("error.notFound")}
        </h1>
        <p className="text-muted-foreground max-w-md text-center">
          {t("error.resourceDoesNotExist")}{" "}
          <TurboLink
            className="text-primary underline underline-offset-4"
            href={pathsConfig.marketing.docs.index}
          >
            {t("helpGuides")}
          </TurboLink>
        </p>
      </div>

      <TurboLink
        href={pathsConfig.index}
        className={buttonVariants({ variant: "outline" })}
      >
        {t("goBackHome")}
      </TurboLink>
    </div>
  );
}
