import { Button as ButtonPrimitive } from "@base-ui/react/button";

import { cn } from "@workspace/ui";

/**
 * A chip (BRAND §4.5): a suggested question or a filter. Round, with a
 * control edge; `aria-pressed` fills the selected one.
 */
function Chip({ className, ...props }: ButtonPrimitive.Props) {
  return (
    <ButtonPrimitive
      data-slot="chip"
      className={cn(
        "border-panel-edge bg-card text-muted-foreground hover:text-foreground hover:bg-secondary aria-pressed:bg-accent aria-pressed:text-accent-foreground focus-visible:outline-ring inline-flex min-h-8 shrink-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-full border px-3 text-sm font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid disabled:pointer-events-none disabled:opacity-50 aria-pressed:border-transparent max-md:min-h-11 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

export { Chip };
