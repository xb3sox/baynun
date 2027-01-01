import { useTranslation } from "@workspace/i18n";
import { RetryButton as SharedRetryButton } from "@workspace/ui-web/error-retry";

/** Centered message for empty, error and "nothing selected" states. */
export function Notice({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 p-8 text-center">
      <p className="font-semibold text-balance">{title}</p>
      {description ? (
        <p className="text-muted-foreground max-w-sm text-sm text-pretty">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

/** "Try again" beside a failed read. It stays put, and focused, while trying. */
export function RetryButton({ query }: { query: { refetch: () => unknown } }) {
  const { t } = useTranslation("dashboard");
  return (
    <SharedRetryButton
      label={t("inbox.retry")}
      onRetry={() => query.refetch()}
    />
  );
}
