"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@workspace/ui-web/card";
import { Icons } from "@workspace/ui-web/icons";
import { Skeleton } from "@workspace/ui-web/skeleton";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";

import { IDENTITY_SIGNING_GUIDE } from "../lib/identity";
import { CopyButton } from "./copy-button";

const secretSchema = z.object({ secret: z.string().min(1) });

const secretKey = (orgId: string) => ["widget-identity-secret", orgId];

/**
 * Identity verification (issue #514): the workspace secret the website signs
 * its logged-in user ids with, and how to sign. Admins only, like the API.
 * The secret loads only when asked for, and never goes into the guide.
 */
export function IdentityVerificationCard({
  orgId,
  canManage,
}: {
  orgId: string;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [isRevealed, setIsRevealed] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const query = useQuery({
    queryKey: secretKey(orgId),
    enabled: !!orgId && canManage && isRevealed,
    queryFn: async () => {
      const res = await api.organizations[":id"]["widget-identity"].$get({
        param: { id: orgId },
      });
      if (!res.ok) throw new Error(`Failed to load secret (${res.status})`);
      return secretSchema.parse(await res.json()).secret;
    },
  });

  const rotate = useMutation({
    mutationFn: async () => {
      const res = await api.organizations[":id"][
        "widget-identity"
      ].rotate.$post({ param: { id: orgId } });
      if (!res.ok) throw new Error(`Failed to rotate (${res.status})`);
      return secretSchema.parse(await res.json()).secret;
    },
    // A read started before (or during) the rotation must not put the
    // revoked secret back over the new one.
    onMutate: () => queryClient.cancelQueries({ queryKey: secretKey(orgId) }),
    onSuccess: async (secret) => {
      await queryClient.cancelQueries({ queryKey: secretKey(orgId) });
      queryClient.setQueryData(secretKey(orgId), secret);
      setIsConfirming(false);
      setIsRevealed(true);
      toast.add({ title: t("agents.identity.rotated"), type: "success" });
    },
    onError: () => {
      toast.add({ title: t("agents.identity.rotateError"), type: "error" });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("agents.identity.title")}</CardTitle>
        <CardDescription>{t("agents.identity.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {canManage ? (
          <>
            <SecretRow
              isRevealed={isRevealed}
              isPending={query.isFetching && !query.data}
              isError={query.isError}
              secret={query.data}
              onReveal={() => setIsRevealed(true)}
              onHide={() => {
                setIsRevealed(false);
                // Another admin may rotate it meanwhile: reveal fetches afresh.
                queryClient.removeQueries({ queryKey: secretKey(orgId) });
              }}
              onRetry={() => void query.refetch()}
            />
            {isConfirming ? (
              <div
                role="alert"
                className="bg-muted/60 flex flex-col gap-3 rounded-lg p-3"
              >
                <p className="text-sm">{t("agents.identity.rotateWarning")}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={rotate.isPending}
                    onClick={() => rotate.mutate()}
                  >
                    {rotate.isPending ? <Spinner /> : null}
                    {t("agents.identity.rotateConfirm")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={rotate.isPending}
                    onClick={() => setIsConfirming(false)}
                  >
                    {t("agents.identity.rotateCancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setIsConfirming(true)}
                >
                  <Icons.RotateCcw aria-hidden="true" />
                  {t("agents.identity.rotate")}
                </Button>
              </div>
            )}
          </>
        ) : (
          <p className="text-muted-foreground text-sm">
            {t("agents.identity.restricted")}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">
            {t("agents.identity.guideTitle")}
          </p>
          <p className="text-muted-foreground text-sm">
            {t("agents.identity.guideBody")}
          </p>
          <pre
            dir="ltr"
            aria-label={t("agents.identity.guideLabel")}
            className="bg-muted text-foreground rounded-lg border p-3 text-start font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
          >
            <code>{IDENTITY_SIGNING_GUIDE}</code>
          </pre>
          {canManage ? (
            <div>
              <CopyButton
                text={IDENTITY_SIGNING_GUIDE}
                label={t("agents.identity.copyGuide")}
              />
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function SecretRow({
  isRevealed,
  isPending,
  isError,
  secret,
  onReveal,
  onHide,
  onRetry,
}: {
  isRevealed: boolean;
  isPending: boolean;
  isError: boolean;
  secret: string | undefined;
  onReveal: () => void;
  onHide: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation("dashboard");

  if (!isRevealed) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <code
          dir="ltr"
          aria-label={t("agents.identity.secretLabel")}
          className="bg-muted rounded-md px-2 py-1 font-mono text-xs"
        >
          ••••••••••••••••
        </code>
        <Button type="button" size="sm" variant="outline" onClick={onReveal}>
          <Icons.Eye aria-hidden="true" />
          {t("agents.identity.reveal")}
        </Button>
      </div>
    );
  }
  if (isError) {
    return (
      <LoadErrorRow
        title={t("agents.identity.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={onRetry}
      />
    );
  }
  if (isPending || !secret) return <Skeleton className="h-8 w-full" />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code
        dir="ltr"
        aria-label={t("agents.identity.secretLabel")}
        className="bg-muted min-w-0 rounded-md px-2 py-1 font-mono text-xs break-all"
      >
        {secret}
      </code>
      <CopyButton text={secret} label={t("agents.identity.copySecret")} />
      <Button type="button" size="sm" variant="ghost" onClick={onHide}>
        <Icons.EyeOff aria-hidden="true" />
        {t("agents.identity.hide")}
      </Button>
    </div>
  );
}
