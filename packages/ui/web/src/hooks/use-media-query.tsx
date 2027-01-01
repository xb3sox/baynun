import { useCallback, useSyncExternalStore } from "react";

import { DEFAULT_BREAKPOINTS } from "@workspace/ui";

export const useMediaQuery = (query: string) => {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );

  const getSnapshot = useCallback(
    () => window.matchMedia(query).matches,
    [query],
  );

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
};

export const useBreakpoint = (
  breakpoint: keyof typeof DEFAULT_BREAKPOINTS,
  type: "min" | "max" = "min",
) => {
  const size = DEFAULT_BREAKPOINTS[breakpoint];
  // "max" ends just below the size, as the `max-*:` classes do.
  return useMediaQuery(
    type === "max" ? `(max-width: ${size - 0.02}px)` : `(min-width: ${size}px)`,
  );
};
