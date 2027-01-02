"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@workspace/ui-web/sheet";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { formatDate } from "~/modules/common/records/format";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { restoreVersion } from "./flows-api";

import type { AgentVersions, AgentVersionSummary } from "./flows-api";

/** Older saved flows, each with its way back. */
export function FlowVersionsSheet({
  open,
  onClose,
  orgId,
  agentId,
  canEdit,
  data,
  isError,
  onRetry,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  orgId: string;
  agentId: string;
  canEdit: boolean;
  data: AgentVersions | undefined;
  isError: boolean;
  onRetry: () => Promise<unknown>;
  onRestored: () => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const [asked, setAsked] = useState<AgentVersionSummary | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const restore = useMutation({
    mutationFn: (versionId: string) =>
      restoreVersion(orgId, agentId, versionId, "flows"),
    onSuccess: async () => {
      toast.add({
        title: t("agents.flows.versions.restored"),
        type: "success",
      });
      setIsAsking(false);
      onClose();
      await onRestored();
    },
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
  });

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent size="sm">
        <SheetHeader>
          <SheetTitle className="text-base font-semibold">
            {t("agents.flows.versions.title")}
          </SheetTitle>
          {canEdit ? (
            <SheetDescription>
              {t("agents.flows.versions.description")}
            </SheetDescription>
          ) : null}
        </SheetHeader>
        <SheetBody>
          {!data ? (
            isError ? (
              <LoadErrorRow
                title={t("agents.flows.versions.loadError")}
                retryLabel={t("agents.retry")}
                onRetry={onRetry}
              />
            ) : (
              <Bone className="h-32 w-full" />
            )
          ) : data.versions.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.flows.versions.empty")}
            </p>
          ) : (
            <ul
              aria-label={t("agents.flows.versions.title")}
              className="divide-y"
            >
              {data.versions.map((version) => (
                <li
                  key={version.id}
                  className="flex min-h-14 items-center justify-between gap-3 py-2"
                >
                  <div className="flex min-w-0 flex-col text-sm">
                    <span className="flex items-center gap-2 font-medium">
                      {t("agents.flows.versions.version", {
                        number: version.versionNumber,
                      })}
                      {version.isLive ? (
                        <Badge variant="success">
                          {t("agents.flows.versions.live")}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-muted-foreground">
                      <time dateTime={version.createdAt}>
                        {formatDate(version.createdAt, i18n.language)}
                      </time>
                      {" · "}
                      {t("agents.flows.versions.flowCount", {
                        count: version.flowCount,
                      })}
                    </span>
                  </div>
                  {/* Back to the live flows only helps once they differ. */}
                  {canEdit && (!version.isLive || data.flowsDraftChanged) ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={t("agents.flows.versions.restoreLabel", {
                        number: version.versionNumber,
                      })}
                      onClick={() => {
                        restore.reset();
                        setAsked(version);
                        setIsAsking(true);
                      }}
                    >
                      {t("agents.flows.versions.restore")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </SheetBody>
        <ConfirmDialog
          open={isAsking}
          onOpenChange={setIsAsking}
          title={t("agents.flows.versions.restoreTitle", {
            number: asked?.versionNumber ?? 0,
          })}
          description={t("agents.flows.versions.restoreDescription")}
          confirmLabel={t("agents.flows.versions.restoreConfirm")}
          keepOpen
          pending={restore.isPending}
          error={restore.error ? errorText(restore.error) : null}
          onConfirm={() => asked && restore.mutate(asked.id)}
        />
      </SheetContent>
    </Sheet>
  );
}
