"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Spinner } from "@workspace/ui-web/spinner";

const REFRESH_MS = 4000;

/**
 * Re-renders the demo page while its store is being read (issue #580). A
 * reading that takes long gets a button, so the visitor is never stuck.
 */
export function RefreshWhileReading({ domain }: { readonly domain: string }) {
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
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="flex min-h-9 min-w-0 items-center gap-2.5 font-medium">
        <Spinner aria-hidden className="text-primary size-4 shrink-0" />
        <bdi dir="ltr" className="min-w-0 wrap-anywhere">
          {domain}
        </bdi>
      </p>
      {delayed && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => router.refresh()}
        >
          {t("demo.page.check")}
        </Button>
      )}
    </div>
  );
}
