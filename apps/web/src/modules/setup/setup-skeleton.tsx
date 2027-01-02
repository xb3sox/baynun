import { Skeleton } from "@workspace/ui-web/skeleton";

/** The frame, before it is known which step comes. */
export function SetupSkeleton() {
  return (
    <div aria-hidden className="flex flex-col px-4 md:px-6">
      <div className="flex h-14 items-center justify-between md:h-16">
        <Skeleton className="h-6 w-20" />
        <Skeleton className="hidden h-6 w-80 md:block" />
        <Skeleton className="size-8 rounded-full" />
      </div>
      <Skeleton className="h-5 w-full md:hidden" />
      <div className="mx-auto grid w-full max-w-140 pt-9 md:pt-[max(3rem,8svh)] lg:max-w-280 lg:grid-cols-[minmax(0,30rem)_minmax(0,1fr)] lg:gap-12 xl:gap-16">
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2.5">
            <Skeleton className="h-7 w-60" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-9 w-24" />
        </div>
        <Skeleton className="hidden h-[clamp(26rem,calc(100svh-13rem),36rem)] rounded-xl lg:block" />
      </div>
    </div>
  );
}
