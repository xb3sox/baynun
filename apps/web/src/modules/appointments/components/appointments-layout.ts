import { cn } from "@workspace/ui";

/**
 * In a narrow list, a phone's or a tablet's beside the open menu, the name and
 * its buttons share a line and `NARROW_LINES` hold the rest. The list's own
 * width decides (42rem); below `md` the record list does the same by itself.
 *
 * With more room: time, name, status and the buttons; the service has its own column where
 * there is room and stands under the name where there is not. The agent joins
 * in a workspace with more than one. Every group shares these, so its columns
 * stand under the ones above.
 */
export const LIST_CLASS = cn(
  "[--appointment-columns:minmax(0,1fr)_auto]",
  "@2xl:[--appointment-columns:11.5rem_minmax(0,1fr)_7rem_10.5rem]",
  "@4xl:[--appointment-columns:13rem_minmax(0,1.1fr)_minmax(0,1fr)_7.5rem_10.5rem]",
);

export const WITH_AGENT_CLASS =
  "@5xl:[--appointment-columns:13rem_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,0.8fr)_7.5rem_10.5rem]";

/**
 * The Filter button stands on the title's own line, over its empty end; what
 * is filtered shows below as chips. Only the controls catch the pointer.
 */
export const TOOLBAR_CLASS =
  "pointer-events-none min-w-0 justify-end *:pointer-events-auto md:-mt-0.5";

export const ROW_CLASS =
  "max-md:gap-y-0 max-md:py-2 @max-2xl:gap-y-0 @max-2xl:py-2";

/** A cell, or a line, that `NARROW_LINES` already hold. */
export const WIDE_ONLY = "@max-2xl:hidden";

export const ACTIONS_CLASS = "@max-2xl:col-start-2 @max-2xl:row-start-1";

export const NARROW_LINES =
  "text-muted-foreground col-span-2 flex min-w-0 flex-col gap-1 pt-1.5 pb-1 text-[0.8125rem] md:@2xl:hidden";
