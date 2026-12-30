import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { Icons } from "#components/icons";

interface SpinnerProps extends React.ComponentProps<"svg"> {
  /** Screen-reader text; defaults to the localized "Loading". */
  readonly label?: string;
}

/**
 * The svg stays the only element, so layout classes (`ms-auto`, `shrink-0`)
 * reach the flex child, and callers can leave the status region with
 * `aria-hidden`.
 */
function Spinner({ className, label, ...props }: SpinnerProps) {
  const { t } = useTranslation("common");
  return (
    <Icons.Loader2
      data-slot="spinner"
      role="status"
      aria-label={label ?? t("loading")}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
