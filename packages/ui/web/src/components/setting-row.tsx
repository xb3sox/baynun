import { cn } from "@workspace/ui";

interface SettingRowProps extends Omit<React.ComponentProps<"div">, "title"> {
  readonly label: React.ReactNode;
  readonly description?: React.ReactNode;
  /** Id of the control, so the label names it and a click reaches it. */
  readonly htmlFor?: string;
  readonly descriptionId?: string;
  /** The control: a switch, a short select, one button. */
  readonly children?: React.ReactNode;
}

/**
 * One setting on one line: what it is, what it does, its control at the end.
 * Rows stack inside a card and draw their own hairline.
 */
function SettingRow({
  label,
  description,
  htmlFor,
  descriptionId,
  children,
  className,
  ...props
}: SettingRowProps) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div
      data-slot="setting-row"
      className={cn(
        "flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 not-last:border-b",
        className,
      )}
      {...props}
    >
      <div className="min-w-40 flex-1 text-sm">
        <Label {...(htmlFor && { htmlFor })} className="block font-medium">
          {label}
        </Label>
        {description ? (
          <p id={descriptionId} className="text-muted-foreground mt-0.5">
            {description}
          </p>
        ) : null}
      </div>
      {children ? (
        <div className="flex shrink-0 items-center gap-2">{children}</div>
      ) : null}
    </div>
  );
}

export { SettingRow };
export type { SettingRowProps };
