import { usePathname } from "next/navigation";

import { getPathname, useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { navigationMenuTriggerStyle } from "@workspace/ui-web/navigation-menu";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { NavigationProps } from "./types";

// These are direct links. Native navigation keeps each one in the
// tab order without mounting popup menus or a second focus manager.
export const Navigation = ({
  links,
  onNavigate,
}: NavigationProps & { onNavigate?: () => void }) => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const pathname = usePathname();
  const home = getPathname({ locale: i18n.language, path: pathsConfig.index });
  const inSheet = !!onNavigate;

  return (
    <nav
      aria-label={t("a11y.mainNav")}
      className={inSheet ? "w-full py-2" : "hidden max-w-max flex-1 lg:flex"}
    >
      <ul
        className={cn(
          "flex w-full list-none items-center justify-center",
          inSheet && "flex-col gap-1",
        )}
      >
        {links.map(({ label, href }) => {
          // Native jumps from the open sheet fire hashchange so deferred
          // sections can finish rendering before the final scroll.
          const fragment =
            inSheet &&
            pathname === home &&
            href.startsWith(`${pathsConfig.index}#`)
              ? href.slice(pathsConfig.index.length)
              : null;
          const Link = fragment ? "a" : TurboLink;
          return (
            <li key={label} className={inSheet ? "w-full" : undefined}>
              <Link
                href={fragment ?? href}
                aria-current={
                  pathname ===
                  getPathname({ locale: i18n.language, path: href })
                    ? "page"
                    : undefined
                }
                className={cn(
                  navigationMenuTriggerStyle(),
                  "aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground",
                  inSheet && "min-h-11 w-full justify-start text-base",
                )}
                onClick={onNavigate}
              >
                {i18n.t(label)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};
