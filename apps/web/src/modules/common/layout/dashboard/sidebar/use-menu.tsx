import { useParams, usePathname } from "next/navigation";
import { useCallback } from "react";

import type { Item } from "./types";

/** Which nav items match the current path (a parent matches through its children). */
export const useMenu = () => {
  const pathname = usePathname();
  const params = useParams();

  const normalizedPathname = pathname.replace(
    `/${params.locale?.toString()}`,
    "",
  );

  const isActive = useCallback(
    (item: Item) => {
      function hasActive(item: Item): boolean {
        if (item.menu) {
          return item.menu.some((group) =>
            group.items.some((child) => hasActive(child)),
          );
        } else {
          const exact = item.exact ?? true;
          return exact
            ? normalizedPathname === item.href
            : normalizedPathname.startsWith(item.href);
        }
      }
      return hasActive(item);
    },
    [normalizedPathname],
  );

  /** On the item's own page, not on one below it. */
  const isHere = (item: Item) => normalizedPathname === item.href;

  return { isActive, isHere };
};
