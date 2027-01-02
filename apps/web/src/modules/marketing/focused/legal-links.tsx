"use client";

import { useTranslation } from "@workspace/i18n";

import { TurboLink } from "~/modules/common/turbo-link";
import { getLegalColumn } from "~/modules/marketing/layout/footer/navigation";

const LINK =
  "hover:text-foreground inline-flex min-h-11 cursor-pointer items-center transition-colors";

export const LegalLinks = ({ published }: { published: readonly string[] }) => {
  const { t } = useTranslation("common");

  return (
    <nav aria-label={t("legal.label")}>
      <ul className="flex flex-wrap items-center gap-x-4 sm:justify-center">
        {getLegalColumn(published).items.map((item) => (
          <li key={item.title}>
            {"component" in item ? (
              <item.component className={LINK}>{t(item.title)}</item.component>
            ) : (
              <TurboLink href={item.href} className={LINK}>
                {t(item.title)}
              </TurboLink>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
};
