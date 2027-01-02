"use client";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";

import { FLOW_TEMPLATES } from "./flow-templates";

/** No flow yet: a blank one, or a starter that already works. */
export function FlowEmpty({
  id,
  variant,
  canEdit,
  onPick,
}: {
  id: string;
  variant: "default" | "outline";
  canEdit: boolean;
  onPick: (start: string) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <div className="flex flex-col gap-2">
      <EmptyState
        icon={<Icons.MessageCircleQuestion />}
        title={t("agents.flows.emptyTitle")}
        description={canEdit ? t("agents.flows.empty") : undefined}
      >
        {canEdit ? (
          <Button
            id={id}
            type="button"
            variant={variant}
            onClick={() => onPick("new")}
          >
            <Icons.Plus aria-hidden />
            {t("agents.flows.new")}
          </Button>
        ) : null}
      </EmptyState>
      {canEdit ? (
        <ul
          aria-label={t("agents.flows.templatesTitle")}
          className="bg-card divide-border divide-y overflow-hidden rounded-xl border"
        >
          {FLOW_TEMPLATES.map((kind) => (
            <li
              key={kind}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-sm"
            >
              <div className="min-w-0 flex-1 basis-56">
                <h3 className="font-medium">
                  {t(`agents.flows.templates.${kind}.title`)}
                </h3>
                <p className="text-muted-foreground">
                  {t(`agents.flows.templates.${kind}.description`)}
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`${t("agents.flows.useTemplate")}: ${t(`agents.flows.templates.${kind}.title`)}`}
                onClick={() => onPick(kind)}
              >
                {t("agents.flows.useTemplate")}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
