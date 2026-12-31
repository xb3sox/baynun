import { cn } from "@workspace/ui";
import { Badge } from "@workspace/ui-web/badge";

import { labelDotClass } from "../lib/labels";
import { ONE_LINE } from "../lib/one-line";

/** A label: a colour dot plus its name, so colour is never the only signal. */
export function LabelChip({
  name,
  color,
  className,
}: {
  name: string;
  color: string;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn("max-w-full", className)}>
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-full", labelDotClass(color))}
      />
      <span dir="auto" className={ONE_LINE}>
        {name}
      </span>
    </Badge>
  );
}
