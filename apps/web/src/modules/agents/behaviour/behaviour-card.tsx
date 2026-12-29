"use client";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Badge } from "@workspace/ui-web/badge";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Spinner } from "@workspace/ui-web/spinner";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { ApiError } from "../lib/api-error";

import type { ReactNode } from "react";

/** The card each behaviour editor sits in. */
export function BehaviourCard({
  id,
  title,
  description,
  needsPublish = false,
  children,
}: {
  id: string;
  title: string;
  description: ReactNode;
  /** Saved to a new version, so customers get it on the next publish. */
  needsPublish?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Card>
      <CardHeader className="gap-1 space-y-0 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${id}-title`} className="font-heading font-semibold">
            {title}
          </h3>
          <Badge variant={needsPublish ? "warning" : "secondary"}>
            {needsPublish
              ? t("agents.behaviour.applies.needsPublish")
              : t("agents.behaviour.applies.liveOnSave")}
          </Badge>
        </div>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="px-4 pb-4 sm:px-5 sm:pb-5">
        {children}
      </CardContent>
    </Card>
  );
}

/** Save button and the last save error, or a note for read-only members. */
export function BehaviourSaveRow({
  canEdit,
  pending,
  error,
  saveLabel,
}: {
  canEdit: boolean;
  pending: boolean;
  error: unknown;
  saveLabel: string;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();

  if (!canEdit) {
    return (
      <p className="text-muted-foreground text-xs">
        {t("agents.behaviour.readOnly")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <Alert variant="destructive">
          <Icons.TriangleAlert />
          <AlertDescription>
            {error instanceof ApiError &&
            error.code === "agent.unknown_prompt_variable"
              ? t("agents.behaviour.variables.inUse")
              : errorText(error)}
          </AlertDescription>
        </Alert>
      ) : null}
      <Button type="submit" className="w-fit" disabled={pending}>
        {pending && <Spinner aria-hidden />}
        {pending ? t("agents.behaviour.saving") : saveLabel}
      </Button>
    </div>
  );
}
