"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

/**
 * Inline state for a server render the API rate limited (429): counts down
 * the `Retry-After` seconds and re-renders the route in place on retry,
 * instead of throwing to the full error page.
 *
 * The visible countdown sits outside any live region: an alert whose text
 * changed every second would make screen readers re-read it each tick. The
 * alert is announced once with the initial wait, and a polite status says
 * when retrying is possible.
 */
export function RateLimited({
  retryAfterSeconds,
}: {
  retryAfterSeconds: number;
}) {
  const { t } = useTranslation("common");
  const router = useRouter();
  const [seconds, setSeconds] = useState(retryAfterSeconds);
  const [initialSeconds] = useState(retryAfterSeconds);
  const isReady = seconds <= 0;

  useEffect(() => {
    if (seconds <= 0) {
      return;
    }
    const timer = setTimeout(() => setSeconds((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);

  return (
    <EmptyState
      icon={<Icons.TriangleAlert />}
      title={t("error.rateLimited.title")}
      description={
        isReady
          ? t("error.rateLimited.ready")
          : t("error.rateLimited.retryIn", { count: seconds })
      }
    >
      <p role="alert" className="sr-only">
        {t("error.rateLimited.retryIn", { count: initialSeconds })}
      </p>
      <p role="status" className="sr-only">
        {isReady ? t("error.rateLimited.ready") : null}
      </p>
      <Button variant="outline" onClick={() => router.refresh()}>
        {t("tryAgain")}
      </Button>
    </EmptyState>
  );
}
