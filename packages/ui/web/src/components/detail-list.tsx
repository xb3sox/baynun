import { cn } from "@workspace/ui";

/** Label and value rows: contact panels, side sheets, summaries in dialogs. */
function DetailList({ className, ...props }: React.ComponentProps<"dl">) {
  return (
    <dl
      data-slot="detail-list"
      className={cn("@container flex flex-col text-sm", className)}
      {...props}
    />
  );
}

interface DetailRowProps extends React.ComponentProps<"div"> {
  readonly label: React.ReactNode;
  /** One small control at the end of the row: copy, edit, open. */
  readonly action?: React.ReactNode;
}

/** The value drops under its label when the list is narrower than 16rem. */
function DetailRow({
  label,
  action,
  children,
  className,
  ...props
}: DetailRowProps) {
  return (
    <div
      data-slot="detail-row"
      className={cn(
        "grid min-h-9 gap-x-3 py-1.5 leading-6 @3xs:grid-cols-[7rem_minmax(0,1fr)]",
        className,
      )}
      {...props}
    >
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1 wrap-anywhere">{children}</div>
        {action ? <div className="-my-1 shrink-0">{action}</div> : null}
      </dd>
    </div>
  );
}

export { DetailList, DetailRow };
export type { DetailRowProps };
