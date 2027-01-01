"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Icons } from "@workspace/ui-web/icons";

/**
 * Someone else replied after this user opened the thread (issue #517): the
 * reply, template or email draft approval is held until they read it or
 * choose to send anyway.
 */
export function CollisionNotice({
  busy,
  onSendAnyway,
  onReview,
}: {
  busy: boolean;
  onSendAnyway: () => void;
  onReview: () => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div
      role="alert"
      className="bg-warning-tint flex w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl py-2 ps-3 pe-2 text-start text-sm"
    >
      <Icons.TriangleAlert
        aria-hidden
        className="text-warning size-4 shrink-0 self-start sm:mt-1"
      />
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-medium text-pretty">{t("inbox.collision.title")}</p>
        <p className="text-muted-foreground text-xs text-pretty">
          {t("inbox.collision.description")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button type="button" size="sm" variant="outline" onClick={onReview}>
          {t("inbox.collision.review")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onSendAnyway}
        >
          {t("inbox.collision.sendAnyway")}
        </Button>
      </div>
    </div>
  );
}
