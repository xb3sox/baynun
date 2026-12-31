import { usePathname } from "next/navigation";

import { getPathname, useTranslation } from "@workspace/i18n";

import { pathsConfig } from "~/config/paths";
import { TurboLink } from "~/modules/common/turbo-link";

import type { NavigationProps } from "./types";

// These are direct links. Native navigation keeps each one in the
// tab order without mounting popup menus or a second focus manager.
export const Navigation = ({
  links,
  onNavigate,
  className,
}: NavigationProps & { onNavigate?: () => void; className?: string }) => {
  const { t, i18n } = useTranslation(["common", "marketing"]);
  const pathname = usePathname();

  return (
    <nav aria-label={t("a11y.mainNav")} className={className}>
      <ul>
        {links.map(({ label, href }) => (
          <li key={label}>
            <NavigationLink
              href={href}
              onNavigate={onNavigate}
              aria-current={
                pathname === getPathname({ locale: i18n.language, path: href })
                  ? "page"
                  : undefined
              }
            >
              {i18n.t(label)}
            </NavigationLink>
          </li>
        ))}
      </ul>
    </nav>
  );
};

/** One link of the header, or of the open sheet (`onNavigate` closes it). */
export const NavigationLink = ({
  href,
  onNavigate,
  children,
  ...props
}: Omit<React.ComponentProps<"a">, "href" | "ref"> & {
  href: string;
  onNavigate?: () => void;
}) => {
  const { i18n } = useTranslation("common");
  const pathname = usePathname();
  const home = getPathname({ locale: i18n.language, path: pathsConfig.index });
  // Native jumps from the open sheet fire hashchange so deferred
  // sections can finish rendering before the final scroll.
  const isJump =
    !!onNavigate &&
    pathname === home &&
    href.startsWith(`${pathsConfig.index}#`);

  return isJump ? (
    <a
      {...props}
      href={href.slice(pathsConfig.index.length)}
      onClick={onNavigate}
    >
      {children}
    </a>
  ) : (
    <TurboLink {...props} href={href} onClick={onNavigate}>
      {children}
    </TurboLink>
  );
};
