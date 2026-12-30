import { useTranslation } from "@workspace/i18n";
import { CommandItem } from "@workspace/ui-web/command";
import { Icons } from "@workspace/ui-web/icons";

export const retryRowId = (id: string) => `retry:${id}`;

/**
 * Stands in a list for what could not be loaded. A row like the others, so the
 * arrow keys and Enter reach it.
 */
export function RetryRow({
  id,
  text,
  onRetry,
}: {
  readonly id: string;
  readonly text: string;
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation("common");
  return (
    <CommandItem
      value={retryRowId(id)}
      onSelect={onRetry}
      className="min-h-9 gap-2.5 pe-3 max-md:min-h-11 pointer-coarse:min-h-11"
    >
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center"
      >
        <Icons.TriangleAlert className="text-destructive" />
      </span>
      <span className="min-w-0 flex-1">{text}</span>
      <span className="text-primary shrink-0 font-medium">{t("tryAgain")}</span>
    </CommandItem>
  );
}
