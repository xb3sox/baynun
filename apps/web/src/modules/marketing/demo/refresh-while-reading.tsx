"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
const REFRESH_MS = 4000;

/** Re-renders the demo page while its store is being read (issue #580). */
export function RefreshWhileReading() {
  const router = useRouter();
  const { t } = useTranslation("marketing");
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    const timeout = window.setTimeout(() => setDelayed(true), 30000);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
    };
  }, [router]);
  return (
    <div className="flex flex-col gap-3">
      <progress
        aria-label={t("demo.page.indexing.title")}
        className="accent-primary h-2 w-full"
      />
      {delayed && (
        <Button
          type="button"
          variant="outline"
          onClick={() => router.refresh()}
        >
          {t("demo.page.check")}
        </Button>
      )}
    </div>
  );
}
