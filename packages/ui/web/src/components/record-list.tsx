import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@workspace/ui";

interface RecordListProps extends React.ComponentProps<"ul"> {
  /** Grid columns from 768 px up, e.g. "minmax(0,2fr) minmax(0,1fr) 2.5rem". */
  readonly columns: string;
  /** Column names from 768 px up. Each cell also says its own name. */
  readonly headers?: readonly React.ReactNode[];
}

/**
 * Records that open a page: agents, sources, rules, channels. Columns on a
 * desktop, two-line rows on a phone, always one list. Use `Table` when people
 * sort, select or compare numbers.
 */
function RecordList({
  columns,
  headers,
  className,
  style,
  children,
  ...props
}: RecordListProps) {
  return (
    <div
      data-slot="record-list"
      style={{ "--record-columns": columns, ...style } as React.CSSProperties}
      className={cn(
        "bg-card text-card-foreground overflow-hidden rounded-xl border",
        className,
      )}
    >
      {headers ? (
        <div
          aria-hidden
          className="text-muted-foreground hidden h-10 grid-cols-(--record-columns) items-center gap-4 border-b px-4 text-xs font-medium md:grid"
        >
          {headers.map((header, index) => (
            <span key={index} className="min-w-0 truncate">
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
        "has-[[data-slot=record-link]]:hover:bg-muted/50 relative grid min-h-14 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-4 py-2.5 text-sm transition-colors md:min-h-12 md:grid-cols-(--record-columns)",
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
        className,
      )}
      {...props}
    >
      {label ? <span className="sr-only">{label}: </span> : null}
      {children}
    </div>
  );
}

/** Buttons in a row sit above its link. */
function RecordActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="record-actions"
      className={cn(
        "relative z-1 flex items-center justify-end gap-1 max-md:col-start-2 max-md:row-start-1 max-md:-me-2",
        className,
      )}
      {...props}
    />
  );
}

export { RecordList, RecordRow, RecordLink, RecordCell, RecordActions };
export type { RecordListProps, RecordCellProps };
