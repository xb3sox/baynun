import { Bone } from "~/modules/common/states/skeletons";

/** A list of devices, passkeys or connections while it loads. */
export const RowsSkeleton = ({ rows = 1 }: { readonly rows?: number }) => (
  <div aria-hidden className="divide-border flex flex-col divide-y">
    {Array.from({ length: rows }, (_, row) => (
      <div key={row} className="flex min-h-14 items-center gap-3 py-2.5">
        <Bone className="size-4 shrink-0 rounded" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Bone className="h-3 w-40 max-w-full rounded-full" />
          <Bone className="h-2.5 w-56 max-w-full rounded-full" />
        </div>
      </div>
    ))}
  </div>
);
