import { Button as ButtonPrimitive } from "@base-ui/react/button";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

const PILL =
  "border-input inline-flex w-fit max-w-full min-w-0 items-center gap-2 rounded-full border text-sm font-medium";

const SIZES = {
  default: "h-11 px-4",
  /** Under a chat answer: 36 px, still 44 px for a finger. */
  sm: "h-9 px-3 pointer-coarse:h-11",
} as const;

interface SourcePillProps extends Omit<ButtonPrimitive.Props, "children"> {
  /** The source's name, the only text in the pill. */
  readonly name: string;
  readonly size?: keyof typeof SIZES;
}

/**
 * The source under an answer (BRAND §4.4): a page icon and the name only. A
 * button when it opens the quote (`onClick`), plain text otherwise. Put a
 * page number or an index in `aria-label` or `title`, never in the pill.
 */
function SourcePill({
  name,
  size = "default",
  className,
  onClick,
  ...props
}: SourcePillProps) {
  const content = (
    <>
      <Icons.FileText
        aria-hidden
        className="text-muted-foreground size-4 shrink-0"
      />
      <span dir="auto" className="truncate">
        {name}
      </span>
    </>
  );
  if (!onClick) {
    return (
      <span
        data-slot="source-pill"
        className={cn(
          PILL,
          SIZES[size],
          typeof className === "string" && className,
        )}
      >
        {content}
      </span>
    );
  }
  return (
    <ButtonPrimitive
      data-slot="source-pill"
      onClick={onClick}
      className={cn(
        PILL,
        SIZES[size],
        "hover:bg-secondary aria-pressed:bg-accent focus-visible:outline-ring cursor-pointer touch-manipulation transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
        className,
      )}
      {...props}
    >
      {content}
    </ButtonPrimitive>
  );
}

export { SourcePill };
export type { SourcePillProps };
