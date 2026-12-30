import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva } from "class-variance-authority";

import { cn } from "@workspace/ui";

import type { VariantProps } from "class-variance-authority";

const badgeVariants = cva(
  "focus-visible:border-ring focus-visible:outline-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive group/badge inline-flex min-h-5.5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border px-2 text-xs font-medium whitespace-nowrap transition-all transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      // Tinted variants mix into an opaque card colour, not a translucent
      // fill, so the label keeps AA on any row (selected rows included).
      variant: {
        default:
          "bg-primary text-primary-foreground [a]:hover:bg-primary/80 border-transparent",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80 border-transparent",
        destructive:
          "text-destructive border-transparent bg-[color-mix(in_oklab,var(--destructive)_8%,var(--card))] dark:bg-[color-mix(in_oklab,var(--destructive)_15%,var(--card))] [a]:hover:bg-[color-mix(in_oklab,var(--destructive)_10%,var(--card))]",
        success:
          "text-success border-transparent bg-[color-mix(in_oklab,var(--success)_8%,var(--card))] dark:bg-[color-mix(in_oklab,var(--success)_15%,var(--card))] [a]:hover:bg-[color-mix(in_oklab,var(--success)_10%,var(--card))]",
        warning:
          "text-warning border-transparent bg-[color-mix(in_oklab,var(--warning)_8%,var(--card))] dark:bg-[color-mix(in_oklab,var(--warning)_15%,var(--card))] [a]:hover:bg-[color-mix(in_oklab,var(--warning)_10%,var(--card))]",
        // The tag (BRAND §4.5): a control edge and no fill.
        outline:
          "border-panel-edge bg-card text-foreground [a]:hover:bg-secondary [a]:hover:text-secondary-foreground",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50 border-transparent",
        link: "text-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ className, variant })),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
