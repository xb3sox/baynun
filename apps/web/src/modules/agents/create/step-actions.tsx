import { cn } from "@workspace/ui";

/**
 * The way on, then the way back: the same order and the same edge on every
 * step. On a phone the first one takes the room that is left.
 */
export function StepActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 max-sm:*:first:flex-1",
        className,
      )}
      {...props}
    />
  );
}
