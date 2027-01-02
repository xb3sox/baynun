"use client";

import { useTranslation } from "@workspace/i18n";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Icons } from "@workspace/ui-web/icons";

import {
  SCENARIO_TEMPLATES,
  draftFromTemplate,
  emptyScenarioDraft,
} from "../lib/evals-api";

import type { ScenarioDraft } from "../lib/evals-api";

const ROW =
  "hover:bg-muted/50 focus-visible:outline-ring flex min-h-14 w-full cursor-pointer flex-col justify-center px-3 py-2 text-start text-sm outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid";

/** Pick a ready customer, or write one. */
export function CustomerPicker({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (draft: ScenarioDraft) => void;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("agents.evals.choose")}</DialogTitle>
        </DialogHeader>
        <ul className="divide-y overflow-hidden rounded-xl border">
          {SCENARIO_TEMPLATES.map((template) => (
            <li key={template.id}>
              <button
                type="button"
                className={ROW}
                onClick={() => onPick(draftFromTemplate(template, t))}
              >
                <span className="font-medium">
                  {t(`agents.evals.templates.${template.id}.name`)}
                </span>
                <span className="text-muted-foreground">
                  {t(`agents.evals.templates.${template.id}.goal`)}
                </span>
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className={`${ROW} flex-row items-center justify-start gap-2 font-medium`}
              onClick={() => onPick(emptyScenarioDraft())}
            >
              <Icons.Pencil aria-hidden className="size-4" />
              {t("agents.evals.writeOwn")}
            </button>
          </li>
        </ul>
      </DialogContent>
    </Dialog>
  );
}
