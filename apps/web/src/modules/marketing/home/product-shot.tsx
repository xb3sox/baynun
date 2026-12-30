import Image from "next/image";

import { cn } from "@workspace/ui";

import { getLocale, getTranslation } from "~/lib/i18n";

import styles from "./product-shot.module.css";

const SHOTS = [
  { theme: "light", className: "dark:hidden" },
  { theme: "dark", className: "hidden dark:block" },
] as const;

/** The real inbox with sample data, in the page's own theme and language. */
export const ProductShot = async () => {
  const [locale, { t }] = await Promise.all([
    getLocale(),
    getTranslation({ ns: "marketing" }),
  ]);
  return (
    <div className="mx-auto mt-14 w-full max-w-360 px-3 sm:px-6">
      <div
        className={cn(
          styles.stage,
          "relative isolate overflow-hidden rounded-2xl px-3 pt-8 sm:rounded-4xl sm:px-14 sm:pt-16",
        )}
      >
        {SHOTS.map(({ theme, className }) => (
          <Image
            key={theme}
            src={`/rd/inbox-${locale}-${theme}.png`}
            alt={t("landing.inbox.label")}
            width={2880}
            height={1800}
            priority={theme === "light"}
            unoptimized
            className={cn(
              styles.shot,
              "h-auto w-full rounded-t-xl max-sm:w-[190%] max-sm:max-w-none",
              className,
            )}
          />
        ))}
      </div>
    </div>
  );
};
