import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva } from "class-variance-authority";

import { cn } from "@workspace/ui";

import type { VariantProps } from "class-variance-authority";

const buttonVariants = cva(
  "focus-visible:outline-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:aria-invalid:border-destructive/50 group/button inline-flex shrink-0 cursor-pointer touch-manipulation items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 aria-invalid:ring-[3px] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-']):not([class*='w-']):not([class*='h-'])]:size-4",
  {
    variants: {
      variant: {
        // Filled ones draw an edge in forced colours, where fills go.
        default:
          "bg-primary text-primary-foreground hover:bg-primary-hover disabled:not-has-data-[slot=spinner]:bg-foreground/8 disabled:not-has-data-[slot=spinner]:text-muted-foreground shadow-sm disabled:opacity-100 disabled:shadow-none dark:font-semibold forced-colors:border",
        outline:
          "border-panel-edge bg-card hover:bg-secondary hover:text-secondary-foreground aria-expanded:bg-secondary aria-expanded:text-secondary-foreground border shadow-sm",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80 aria-expanded:bg-secondary aria-expanded:text-secondary-foreground forced-colors:border",
        ghost:
          "hover:bg-secondary hover:text-secondary-foreground aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        destructive:
          "bg-destructive text-destructive-foreground font-semibold hover:bg-[color-mix(in_oklab,var(--destructive)_85%,var(--foreground))] forced-colors:border",
        // The quiet danger-zone button: destructive ink on the page, no fill.
        "destructive-outline":
          "text-destructive border-destructive hover:bg-destructive/10 hover:text-destructive aria-expanded:bg-destructive/10 border bg-transparent",
        link: "text-primary underline-offset-4 hover:underline",
        // The one button on the indigo band: paper, with a paper focus ring.
        band: "bg-background text-primary hover:bg-accent focus-visible:outline-background dark:bg-foreground dark:text-primary-foreground dark:hover:bg-accent-foreground dark:focus-visible:outline-foreground font-semibold forced-colors:border",
      },
      size: {
        default:
          "h-9 px-3.5 py-2 in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2 max-md:min-h-11",
        // For dense rows only: 32 px on a computer, 44 px on phones.
        xs: "h-7 gap-1.5 px-2.5 text-xs in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 max-md:min-h-11 [&_svg:not([class*='size-'])]:size-3",
        // Same height as the default, with less padding and smaller text.
        sm: "h-8 gap-1.5 px-3 text-sm in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5 max-md:min-h-11",
        // The public site.
        lg: "h-12 px-6 has-data-[icon=inline-end]:pe-4 has-data-[icon=inline-start]:ps-4",
        band: "h-16 px-8 max-md:h-14",
        icon: "size-9 max-md:min-h-11 max-md:min-w-11",
        "icon-xs":
          "size-8 in-data-[slot=button-group]:rounded-md max-md:min-h-11 max-md:min-w-11 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-8 in-data-[slot=button-group]:rounded-md max-md:min-h-11 max-md:min-w-11",
        "icon-lg": "size-12",
      },
    },
    compoundVariants: [
      // A link lines up with the text around it.
      { variant: "link", size: ["default", "sm", "xs"], className: "px-0" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
