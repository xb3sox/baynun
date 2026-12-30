"use client";

import { cn } from "@workspace/ui";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
} from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { SidebarLogo } from "./index";

/** A section of the menu: how many items, and whether a label stands above. */
export interface MenuShape {
  readonly items: number;
  readonly hasLabel?: boolean;
  readonly isFoot?: boolean;
}

const WIDTHS = ["w-16", "w-20", "w-14", "w-24"] as const;

/**
 * The menu before the role is known: the real column, open or closed as it was
 * left, with a bar where each item will be.
 */
export function DashboardSidebarSkeleton({
  shape,
}: {
  readonly shape: readonly MenuShape[];
}) {
  return (
    <Sidebar
      variant="inset"
      collapsible="icon"
      className="top-(--shell-banners,0px) h-[calc(100svh-var(--shell-banners,0px))]"
    >
      <SidebarHeader>
        <SidebarLogo />
      </SidebarHeader>
      <SidebarContent aria-hidden>
        {shape.map((section, index) => (
          <SidebarGroup
            key={index}
            className={cn("px-2 py-1.5", section.isFoot && "mt-auto")}
          >
            {section.hasLabel && (
              <div className="flex h-8 items-center px-2 group-data-[collapsible=icon]:hidden">
                <Skeleton className="h-2.5 w-16 rounded-full" />
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              {Array.from({ length: section.items }, (_, item) => (
                <div
                  key={item}
                  className="flex h-8 items-center gap-2.5 px-2 pointer-coarse:h-11"
                >
                  <Skeleton className="size-4 shrink-0" />
                  <Skeleton
                    className={cn(
                      "h-3 rounded-full group-data-[collapsible=icon]:hidden",
                      WIDTHS[(index + item) % WIDTHS.length],
                    )}
                  />
                </div>
              ))}
            </div>
          </SidebarGroup>
        ))}
      </SidebarContent>
    </Sidebar>
  );
}
