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
