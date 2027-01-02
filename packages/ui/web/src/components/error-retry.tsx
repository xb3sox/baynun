"use client";

import { useTransition } from "react";

import { Button } from "#components/button";
import { EmptyState } from "#components/empty-state";
import { Icons } from "#components/icons";
import { Spinner } from "#components/spinner";

interface RetryButtonProps {
  readonly label: string;
  /** Return the promise of the new attempt: the button shows it until it ends. */
  readonly onRetry: () => unknown;
  readonly className?: string;
}

interface ErrorRetryProps {
  readonly title: string;
  readonly description?: string;
  readonly retryLabel: string;
  readonly onRetry: RetryButtonProps["onRetry"];
  readonly className?: string;
}

function RetryButton({ label, onRetry, className }: RetryButtonProps) {
  const [isRetrying, startRetry] = useTransition();

  return (
    <Button
      type="button"
      variant="outline"
      disabled={isRetrying}
      focusableWhenDisabled
      onClick={() =>
        startRetry(async () => {
          await onRetry();
        })
      }
      className={className}
    >
      {isRetrying && <Spinner aria-hidden />}
      {label}
    </Button>
  );
}

/** A failed load, announced to assistive tech, with a retry action. */
function ErrorRetry({
  title,
  description,
  retryLabel,
  onRetry,
  className,
}: ErrorRetryProps) {
  return (
    <EmptyState
      role="alert"
      icon={<Icons.TriangleAlert />}
      title={title}
      description={description}
      className={className}
    >
      <RetryButton label={retryLabel} onRetry={onRetry} />
    </EmptyState>
  );
}

export { ErrorRetry, RetryButton };
export type { ErrorRetryProps, RetryButtonProps };
