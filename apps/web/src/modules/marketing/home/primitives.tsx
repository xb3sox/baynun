import { cn } from "@workspace/ui";

import type { ComponentProps } from "react";

/** Page width (BRAND §4.3): 1240 px of content, 40 px margins, 20 on phones. */
export const Container = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    {...props}
    className={cn("mx-auto w-full max-w-330 px-5 sm:px-10", className)}
  />
);

/**
 * Below-the-fold block: the browser skips its layout and paint until it nears
 * the viewport, so the first paint only lays out the hero. The intrinsic size
 * is a placeholder height that the real one replaces once rendered.
 *
 * When the URL targets an element on the page (e.g. /ar#faq), every block
 * renders normally: otherwise the browser scrolls to the fragment using the
 * placeholder heights and lands in the wrong place once the real ones arrive.
 */
export const Deferred = ({ className, ...props }: ComponentProps<"div">) => (
  <div
    {...props}
    className={cn(
      "[content-visibility:auto] [main:has(:target)_&]:[content-visibility:visible]",
      className,
    )}
  />
);
