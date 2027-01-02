"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

/** A part of Billing the server could not read: what failed, and the way out. */
export const ReloadLine = ({ text }: { readonly text: string }) => {
  const { t } = useTranslation("billing");
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border px-4 py-3 text-sm"
    >
      <p className="min-w-0 flex-1 basis-60 text-pretty">{text}</p>
      <Button
        variant="outline"
        size="sm"
        className="max-sm:w-full"
        onClick={() => window.location.reload()}
      >
        {t("settings.reload")}
      </Button>
    </div>
  );
};
