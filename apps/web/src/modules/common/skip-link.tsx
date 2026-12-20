import { getTranslation } from "~/lib/i18n";

/**
 * First focusable element of a page: jumps to the `#main` landmark. Hidden
 * until it receives keyboard focus.
 */
export const SkipLink = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <a
      href="#main"
      className="bg-primary text-primary-foreground focus-visible:outline-ring sr-only z-[1000000] rounded-md px-4 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid"
    >
      {t("skipToContent")}
    </a>
  );
};
