"use client";

// Ported from coss ui `tabs` (https://coss.com/ui, MIT, cosscom/ui): Base UI
// tabs with a sliding indicator. One tab system for the app (#271):
// `default` slides, `static` fills the selected tab, `line` underlines it. Adapted to
// Baynun tokens, the solid focus outline and logical properties; the
// indicator is positioned with Base UI's measured offsets (physical px), so
// it stays correct in RTL.

import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva } from "class-variance-authority";

import { cn } from "@workspace/ui";

import type { VariantProps } from "class-variance-authority";
import type { CSSProperties } from "react";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list text-muted-foreground relative z-0 inline-flex w-fit items-center justify-center gap-0.5 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col",
  {
    variants: {
      variant: {
        default: "bg-muted rounded-lg p-0.5 group-data-horizontal/tabs:h-9",
        // Persistent selection for multi-line labels, including before hydration.
        static: "bg-muted items-stretch rounded-lg p-0.5",
        line: "gap-1 rounded-none border-b group-data-horizontal/tabs:h-10",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

/** Base UI exposes the active tab's box as CSS variables on the indicator. */
const indicatorStyle: CSSProperties = {
  left: 0,
  bottom: 0,
  width: "var(--active-tab-width)",
  height: "var(--active-tab-height)",
  translate: "var(--active-tab-left) calc(-1 * var(--active-tab-bottom))",
};

function TabsList({
  className,
  variant = "default",
  children,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    >
      {children}
      {variant !== "static" && (
        <TabsPrimitive.Indicator
          data-slot="tab-indicator"
          style={indicatorStyle}
          className={cn(
            "ease-baynun pointer-events-none absolute transition-[width,translate] duration-(--duration-enter) motion-reduce:transition-none",
            variant === "line"
              ? "bg-primary z-10 h-0.5! translate-y-px"
              : "bg-background dark:bg-secondary -z-1 rounded-md shadow-sm",
          )}
        />
      )}
    </TabsPrimitive.List>
  );
}

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "text-muted-foreground hover:text-foreground data-active:text-foreground relative inline-flex h-full flex-1 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-micro) group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50",
        "focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
        "group-data-[variant=static]/tabs-list:data-active:bg-background dark:group-data-[variant=static]/tabs-list:data-active:bg-secondary group-data-[variant=static]/tabs-list:h-auto group-data-[variant=static]/tabs-list:min-h-11 group-data-[variant=static]/tabs-list:data-active:shadow-sm",
        "group-data-[variant=line]/tabs-list:hover:bg-accent/60 group-data-[variant=line]/tabs-list:h-8 group-data-[variant=line]/tabs-list:flex-none group-data-[variant=line]/tabs-list:px-3",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "focus-visible:outline-ring flex-1 rounded-md text-sm outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid",
        className,
      )}
      {...props}
    />
  );
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants };
