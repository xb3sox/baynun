import { Button as ButtonPrimitive } from "@base-ui/react/button";

import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

const PILL =
  "border-input inline-flex h-11 w-fit max-w-full min-w-0 items-center gap-2 rounded-full border px-4 text-sm font-medium";

interface SourcePillProps extends Omit<ButtonPrimitive.Props, "children"> {
  /** The source's name, the only text in the pill. */
  readonly name: string;
}

/**
 * The source under an answer (BRAND §4.4): a page icon and the name only. A
 * button when it opens the quote (`onClick`), plain text otherwise. Put a
 * page number or an index in `aria-label` or `title`, never in the pill.
 */
function SourcePill({ name, className, onClick, ...props }: SourcePillProps) {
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
        className={cn(PILL, typeof className === "string" && className)}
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
