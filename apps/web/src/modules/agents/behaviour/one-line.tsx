import { cn } from "@workspace/ui";

/**
 * Text people typed, on one line. It sits where the page starts and is cut at
 * its own end, so a long English line in an Arabic page keeps its beginning.
 */
export function OneLine({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={cn("flex min-w-0", className)}>
      <bdi className="truncate">{children}</bdi>
    </span>
  );
}
