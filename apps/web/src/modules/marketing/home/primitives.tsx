import { cn } from "@workspace/ui";

import { getTranslation } from "~/lib/i18n";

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

/** A section heading (BRAND §4.2). No eyebrow above it. */
export const SectionTitle = ({
  id,
  text,
  className,
}: {
  id: string;
  text: string;
  className?: string;
}) => (
  <h2 id={id} className={cn("type-h2 text-balance", className)}>
    {text}
  </h2>
);

/** "Example" under every picture that shows sample data (BRAND §4.6). */
export const Sample = async ({
  as: Tag = "p",
  text,
  className,
}: {
  as?: "p" | "figcaption";
  /** Names the kind of business; otherwise just "Example". */
  text?: string;
  className?: string;
}) => {
  const { t } = await getTranslation({ ns: "marketing" });
  return (
    <Tag
      className={cn("text-muted-foreground text-base font-medium", className)}
    >
      {text ?? t("landing.example")}
    </Tag>
  );
};

/*
 * Message bubbles (BRAND §4.5): the customer on sand at the start side, the
 * agent on tint at the end side, a teammate on paper with an ink edge.
 */
const BUBBLE =
  "type-lead px-5 py-3 rounded-bubble w-fit max-w-full text-pretty";

export const CustomerBubble = ({
  className,
  ...props
}: ComponentProps<"p">) => (
  <p
    {...props}
    className={cn(BUBBLE, "bg-secondary rounded-ss-bubble-corner", className)}
  />
);

export const AgentBubble = ({ className, ...props }: ComponentProps<"p">) => (
  <p
    {...props}
    className={cn(BUBBLE, "bg-ai rounded-se-bubble-corner ms-auto", className)}
  />
);

export const TeamBubble = ({ className, ...props }: ComponentProps<"p">) => (
  <p
    {...props}
    className={cn(
      BUBBLE,
      "border-foreground rounded-ss-bubble-corner border",
      className,
    )}
  />
);
