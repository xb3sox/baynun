"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import * as z from "zod";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Disclosure } from "@workspace/ui-web/disclosure";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import {
  SettingsCard,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { CodeBlock } from "~/modules/common/records/code-block";
import { CopyRow } from "~/modules/common/records/copy-row";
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
  });

  if (!canManage) {
    return (
      <SettingsCard>
        <SettingsCardHeader>
          <SettingsCardTitle>{t("agents.identity.title")}</SettingsCardTitle>
          <SettingsCardDescription>
            {t("agents.identity.restricted")}
          </SettingsCardDescription>
        </SettingsCardHeader>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard className="pt-4">
      <Disclosure
        label={t("agents.identity.title")}
        contentClassName="flex flex-col gap-6 text-sm"
      >
        <div className="flex flex-col gap-3">
          <p className="text-muted-foreground">
            {t("agents.identity.description")}
          </p>
          <div className="flex flex-col gap-2">
            <p className="font-medium">{t("agents.identity.secretLabel")}</p>
            <SecretRow
              isRevealed={isRevealed}
              isError={query.isError}
              secret={query.data}
              onReveal={() => setIsRevealed(true)}
              onHide={() => {
                setIsRevealed(false);
                // Another admin may replace it meanwhile: Show asks afresh.
                queryClient.removeQueries({ queryKey: secretKey(orgId) });
              }}
              onRetry={() => query.refetch()}
            />
            <p className="text-muted-foreground">
              {t("agents.identity.shared")}
            </p>
          </div>
          <ConfirmDialog
            trigger={
              <Button type="button" variant="outline" className="w-fit">
                {t("agents.identity.rotate")}
              </Button>
            }
            open={isConfirming}
            onOpenChange={(open) => {
              setIsConfirming(open);
              if (open) rotate.reset();
            }}
            title={t("agents.identity.rotateTitle")}
            description={t("agents.identity.rotateWarning")}
            confirmLabel={t("agents.identity.rotateConfirm")}
            destructive
            keepOpen
            pending={rotate.isPending}
            error={rotate.isError ? t("agents.identity.rotateError") : null}
            onConfirm={() => rotate.mutate()}
          />
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h3 className="font-medium">{t("agents.identity.guideTitle")}</h3>
            <p className="text-muted-foreground">
              {t("agents.identity.guideBody")}
            </p>
          </div>
          <CodeBlock
            code={IDENTITY_SIGNING_GUIDE}
            label={t("agents.identity.guideLabel")}
          />
          <CopyButton
            text={IDENTITY_SIGNING_GUIDE}
            label={t("agents.identity.copyGuide")}
            size="default"
          />
        </div>
      </Disclosure>
    </SettingsCard>
  );
}

function SecretRow({
  isRevealed,
  isError,
  secret,
  onReveal,
  onHide,
  onRetry,
}: {
  isRevealed: boolean;
  isError: boolean;
  secret: string | undefined;
  onReveal: () => void;
  onHide: () => void;
  onRetry: () => unknown;
}) {
  const { t } = useTranslation("dashboard");

  if (isRevealed && isError) {
    return (
      <LoadErrorRow
        title={t("agents.identity.loadError")}
        retryLabel={t("agents.retry")}
        onRetry={onRetry}
      />
    );
  }
  return (
    <div className="flex items-center gap-2">
      {isRevealed && secret ? (
        <CopyRow
          value={secret}
          label={t("agents.identity.secretLabel")}
          className="flex-1"
        />
      ) : (
        <div className="bg-muted/60 text-muted-foreground flex h-10.5 min-w-0 flex-1 items-center gap-2 rounded-lg border px-3 font-mono text-xs max-md:h-13.5">
          <span aria-hidden>••••••••••••</span>
          {isRevealed && <Spinner className="size-4" />}
        </div>
      )}
      <Button
        type="button"
        variant="outline"
        onClick={isRevealed ? onHide : onReveal}
      >
        {t(isRevealed ? "agents.identity.hide" : "agents.identity.reveal")}
      </Button>
    </div>
  );
}
