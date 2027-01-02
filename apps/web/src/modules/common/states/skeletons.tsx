import { cn } from "@workspace/ui";
import {
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Skeleton } from "@workspace/ui-web/skeleton";

import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardHeader,
} from "~/modules/common/layout/dashboard/settings-card";

/**
 * The shapes a page is made of, while it loads. Each takes the room of the
 * part it stands for, so nothing moves when the content arrives. Hidden from
 * screen readers: the page's own status region says that it is loading.
 */

/** Seen on the page and on a card alike; `bg-muted` is lost on a dark card. */
export function Bone({ className }: { readonly className?: string }) {
  return (
    <Skeleton
      className={cn("bg-foreground/8 motion-reduce:animate-none", className)}
    />
  );
}

/** Text never ends at the same place twice. */
const LINE_WIDTHS = ["w-3/5", "w-2/5", "w-1/2", "w-2/3"] as const;
const lineWidth = (index: number) => LINE_WIDTHS[index % LINE_WIDTHS.length];

const times = (count: number) => Array.from({ length: count }, (_, i) => i);

/** One line of text: a bar of its letters' height inside its full line. */
function Line({
  className,
  box = "h-5",
}: {
  readonly className?: string;
  readonly box?: string;
}) {
  return (
    <div className={cn("flex w-full min-w-0 items-center", box)}>
      <Bone className={cn("h-3 max-w-full rounded-full", className)} />
    </div>
  );
}

const CONTROL = "h-9 rounded-md max-md:h-11";

export function HeaderSkeleton({
  action = false,
  avatar = false,
  description = true,
}: {
  /** The page has a main button. */
  readonly action?: boolean;
  /** A record's page starts with its picture. */
  readonly avatar?: boolean;
  readonly description?: boolean;
}) {
  return (
    <div
      aria-hidden
      className="flex w-full flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {avatar ? <Bone className="size-11 shrink-0 rounded-full" /> : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Line box="h-7 sm:h-8" className="h-5 w-40" />
          {description ? <Line className="w-72" /> : null}
        </div>
      </div>
      {action ? (
        <Bone
          className={cn(
            CONTROL,
            "w-32 max-w-full shrink-0",
            avatar ? "md:mt-1" : "sm:-mt-1.5 md:-mt-0.5",
          )}
        />
      ) : null}
    </div>
  );
}

/** The search and the one Filter button above a list. */
export function ToolbarSkeleton() {
  return (
    <div aria-hidden className="flex w-full items-center gap-2">
      <Bone className={cn(CONTROL, "flex-1 md:max-w-80 md:min-w-56")} />
      <Bone className={cn(CONTROL, "w-24 shrink-0")} />
    </div>
  );
}

/** Rows of a `RecordList` or a table. Pass the list's own `columns`. */
export function RecordsSkeleton({
  rows = 8,
  columns = "minmax(0,2fr) minmax(0,1.5fr) minmax(0,1fr) 5rem",
  cells = 4,
  avatar = false,
  header = true,
  className,
}: {
  readonly rows?: number;
  readonly columns?: string;
  /** How many columns `columns` has. */
  readonly cells?: number;
  readonly avatar?: boolean;
  readonly header?: boolean;
  readonly className?: string;
}) {
  const middle = times(Math.max(cells - 2, 0));
  return (
    <div aria-hidden className={cn("w-full", className)}>
      <RecordList
        columns={columns}
        headers={
          header
            ? times(cells).map((cell) => (
                <Line key={cell} className="h-2.5 w-14" />
              ))
            : undefined
        }
      >
        {times(rows).map((row) => (
          <RecordRow key={row} data-skeleton-row>
            <div className="flex min-w-0 items-center gap-3">
              {avatar ? (
                <Bone className="size-7 shrink-0 rounded-full" />
              ) : null}
              <Line className={lineWidth(row)} />
            </div>
            {middle.map((cell) => (
              <RecordCell key={cell} phone={cell === 0 ? "below" : "hide"}>
                <Line
                  className={cn(
                    lineWidth(row + cell + 1),
                    avatar && cell === 0 && "max-md:ms-10",
                  )}
                />
              </RecordCell>
            ))}
            {cells > 1 ? (
              <RecordCell phone="end">
                <Line className="w-12" />
              </RecordCell>
            ) : null}
          </RecordRow>
        ))}
      </RecordList>
    </div>
  );
}

/** Label and value, in a side panel or a record's sheet. */
export function DetailsSkeleton({ rows = 4 }: { readonly rows?: number }) {
  return (
    <div aria-hidden className="flex w-full flex-col">
      {times(rows).map((row) => (
        <div key={row} className="flex min-h-9 items-center gap-4">
          <Line className="w-14" box="h-5 max-w-22" />
          <Line className={lineWidth(row)} />
        </div>
      ))}
    </div>
  );
}

/** Labelled fields, one under the other. The last can be a tall one. */
export function FieldsSkeleton({
  fields = 3,
  tall = false,
}: {
  readonly fields?: number;
  readonly tall?: boolean;
}) {
  return (
    <div aria-hidden className="flex w-full flex-col gap-6">
      {times(fields).map((field) => (
        <div key={field} className="flex flex-col gap-2">
          <Line className={field % 2 ? "w-20" : "w-28"} />
          <Bone
            className={cn(CONTROL, tall && field === fields - 1 && "h-28!")}
          />
        </div>
      ))}
    </div>
  );
}

/** Settings sections: what it is at the start, its field beside or below. */
export function SettingsSkeleton({
  sections = 3,
}: {
  readonly sections?: number;
}) {
  return (
    <div aria-hidden className="flex w-full max-w-180 flex-col gap-6 pt-2">
      {times(sections).map((section) => (
        <SettingsCard key={section}>
          <SettingsCardHeader>
            <Line className="h-3.5 w-32" box="h-6" />
            <Line className={section % 2 ? "w-4/5" : "w-3/5"} />
          </SettingsCardHeader>
          <SettingsCardContent>
            <Bone className={cn(CONTROL, "w-full max-w-md")} />
          </SettingsCardContent>
        </SettingsCard>
      ))}
    </div>
  );
}

/** Conversations in the inbox list. */
export function ConversationsSkeleton({
  rows = 8,
}: {
  readonly rows?: number;
}) {
  return (
    <div aria-hidden className="flex w-full flex-col">
      {times(rows).map((row) => (
        <div
          key={row}
          data-skeleton-row
          className="flex h-16 items-center gap-3 px-3"
        >
          <Bone className="size-9 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center justify-between gap-4">
              <Line className={lineWidth(row + 1)} />
              <Bone className="h-2.5 w-9 shrink-0 rounded-full" />
            </div>
            <Line className={row % 3 === 1 ? "w-3/4" : "w-11/12"} />
          </div>
        </div>
      ))}
    </div>
  );
}
