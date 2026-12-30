import { SidebarInset } from "@workspace/ui-web/sidebar";
import { Skeleton } from "@workspace/ui-web/skeleton";

import { SegmentLoading } from "~/modules/common/states/segment-loading";

import { DashboardInset } from "./inset";
import { DashboardSidebarSkeleton } from "./sidebar/skeleton";

import type { MenuShape } from "./sidebar/skeleton";

/**
 * The whole signed-in frame while the person and their role load: menu, top
 * bar and the page the address names, each where the real one will be.
 */
export function ShellSkeleton({
  menu,
  switcher = true,
  bell = false,
}: {
  readonly menu: readonly MenuShape[];
  /** The admin area has no workspace switcher. */
  readonly switcher?: boolean;
  /** Only a workspace has notifications. */
  readonly bell?: boolean;
}) {
  return (
    <>
      <DashboardSidebarSkeleton shape={menu} />
      <SidebarInset id="main" tabIndex={-1} className="outline-none">
        <div
          aria-hidden
          className="flex h-14 w-full shrink-0 items-center gap-2 border-b px-2 max-md:gap-0 md:px-4"
        >
          <span className="flex size-9 items-center justify-center max-md:size-11 pointer-coarse:size-11">
            <Skeleton className="size-4" />
          </span>
          {switcher ? (
            <div className="flex items-center gap-2 px-2">
              <Skeleton className="size-6" />
              <Skeleton className="h-3.5 w-36 rounded-full" />
            </div>
          ) : null}
          <div className="ms-auto flex items-center gap-1 max-md:gap-0">
            {/* An icon to tap, and from lg a field. */}
            <span className="flex size-9 items-center justify-center max-md:size-11 lg:w-60 pointer-coarse:size-11">
              <Skeleton className="size-4 lg:h-9 lg:w-full" />
            </span>
            {bell ? (
              <span className="flex size-9 items-center justify-center max-md:size-11 pointer-coarse:size-11">
                <Skeleton className="size-4" />
              </span>
            ) : null}
            <span className="flex size-9 items-center justify-center max-md:size-11 pointer-coarse:size-11">
              <Skeleton className="size-8 rounded-full" />
            </span>
          </div>
        </div>
        <DashboardInset>
          <SegmentLoading shape="page" />
        </DashboardInset>
      </SidebarInset>
    </>
  );
}
