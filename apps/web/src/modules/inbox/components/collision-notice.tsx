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
      className="border-warning/60 bg-warning/10 flex flex-col gap-2 rounded-md border p-2 text-sm"
    >
      <p className="flex items-start gap-2 font-medium">
        <Icons.TriangleAlert
          aria-hidden
          className="text-warning mt-0.5 size-4 shrink-0"
        />
        {t("inbox.collision.title")}
      </p>
      <p className="text-muted-foreground text-xs">
        {t("inbox.collision.description")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onReview}>
          {t("inbox.collision.review")}
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={onSendAnyway}>
          {t("inbox.collision.sendAnyway")}
        </Button>
      </div>
    </div>
  );
}
