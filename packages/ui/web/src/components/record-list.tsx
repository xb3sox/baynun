import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@workspace/ui";

interface RecordListProps extends React.ComponentProps<"ul"> {
  /** Grid columns from 768 px up, e.g. "minmax(0,2fr) minmax(0,1fr) 2.5rem". */
  readonly columns: string;
  /** Column names from 768 px up. Each cell also says its own name. */
  readonly headers?: readonly React.ReactNode[];
  /**
   * The last value is a date or a number: it and its header line up at their
   * end. With a menu in the row, end `columns` with 1rem for it.
   */
  readonly isLastAtEnd?: boolean;
}

/**
 * Records that open a page: agents, sources, rules, channels. Columns on a
 * desktop, two-line rows on a phone, always one list. Use `Table` when people
 * sort, select or compare numbers. Put it straight in the page: on a phone it
 * runs from edge to edge, over the page's own margins (`p-4 sm:p-6`).
 */
function RecordList({
  columns,
  headers,
  isLastAtEnd = false,
  className,
  style,
  children,
  ...props
}: RecordListProps) {
  return (
    <div
      data-slot="record-list"
      data-last={isLastAtEnd ? "end" : undefined}
      style={{ "--record-columns": columns, ...style } as React.CSSProperties}
      className={cn(
        "group/records bg-card text-card-foreground overflow-hidden rounded-xl border max-md:-mx-4 max-md:rounded-none max-md:border-x-0 sm:max-md:-mx-6",
        className,
      )}
    >
      {headers ? (
        <div
          aria-hidden
          className="text-muted-foreground hidden h-10 grid-cols-(--record-columns) items-center gap-4 border-b px-4 text-[0.8125rem] font-medium md:grid"
        >
          {headers.map((header, index) => (
            <span
              key={index}
              className="min-w-0 truncate group-data-[last=end]/records:last:text-end"
            >
              {header}
            </span>
          ))}
        </div>
      ) : null}
      <ul className="divide-border divide-y" {...props}>
        {children}
      </ul>
    </div>
  );
}

function RecordRow({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="record-row"
      className={cn(
        "group/row has-[[data-slot=record-link]]:hover:bg-muted/50 relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-4 py-2.5 text-sm transition-colors md:min-h-12 md:grid-cols-(--record-columns) md:py-1.5",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The row's name, and the only link in it: the whole row answers the click.
 * Pass the app's link, or a button that opens a sheet, through `render`.
 */
function RecordLink({
  className,
  render,
  ...props
}: useRender.ComponentProps<"a">) {
  return useRender({
    defaultTagName: "a",
    props: mergeProps<"a">(
      {
        className: cn(
          "focus-visible:after:outline-ring block max-w-full min-w-0 cursor-pointer truncate text-start font-medium outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid",
          className,
        ),
      },
      props,
    ),
    render,
    state: { slot: "record-link" },
  });
}

/** The last value of an `isLastAtEnd` list, with or without a menu after it. */
const LAST_AT_END =
  "md:group-data-[last=end]/records:last:text-end md:group-data-[last=end]/records:has-[+[data-slot=record-actions]]:text-end";

interface RecordCellProps extends React.ComponentProps<"div"> {
  /** The column's name, for screen readers. */
  readonly label?: string;
  /**
   * Where the cell goes on a phone: hidden, on the second line, or at the end
   * of the first line.
   */
  readonly phone?: "hide" | "below" | "end";
}

function RecordCell({
  label,
  phone = "hide",
  className,
  children,
  ...props
}: RecordCellProps) {
  return (
    <div
      data-slot="record-cell"
      className={cn(
        "text-muted-foreground min-w-0 truncate",
        phone === "hide" && "max-md:hidden",
        phone === "below" && "max-md:col-start-1 max-md:text-xs",
        phone === "end" && "max-md:col-start-2 max-md:row-start-1",
        LAST_AT_END,
        className,
      )}
      {...props}
    >
      {label ? <span className="sr-only">{label}: </span> : null}
      {children}
    </div>
  );
}

/**
 * Buttons in a row sit above its link. A menu is light grey until the row is
 * in use, so a list of them stays calm and its end is never an empty strip.
 */
function RecordActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="record-actions"
      className={cn(
        "relative z-1 flex items-center justify-end gap-1 max-md:col-start-2 max-md:row-start-1 max-md:-me-2 md:group-data-[last=end]/records:-me-2",
        "[&>[aria-haspopup=menu]]:text-muted-foreground pointer-fine:not-group-hover/row:not-group-focus-within/row:[&>[aria-haspopup=menu]:not([aria-expanded=true])]:text-input",
        className,
      )}
      {...props}
    />
  );
}

export { RecordList, RecordRow, RecordLink, RecordCell, RecordActions };
export type { RecordListProps, RecordCellProps };
