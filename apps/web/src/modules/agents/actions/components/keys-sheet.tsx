"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Icons } from "@workspace/ui-web/icons";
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
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { usePermission } from "~/modules/organization/hooks/use-permission";

import { useSheet } from "../../behaviour/use-sheet";
import { useApiErrorText } from "../../hooks/use-api-error-text";
import { usesSecret } from "../lib/action-edit";
import {
  deleteSecret,
  isForbiddenError,
  secretsKey,
  updateSecretHosts,
} from "../lib/actions-api";
import {
  canEditSecretHosts,
  MAX_SECRET_HOSTS,
  normalizeSecretHost,
} from "../lib/secret-hosts";
import { KeyDialog } from "./key-dialog";
import { SavedChips } from "./saved-chips";

import type { AgentAction, VaultSecret } from "../lib/actions-api";

interface KeysSheetProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly orgId: string;
  readonly actions: AgentAction[];
  readonly secrets: VaultSecret[] | undefined;
  readonly error: Error | null;
  readonly onRetry: () => unknown;
}

/**
 * Workspace API keys, encrypted at rest by the API's secrets vault. Only names
 * and bound hosts come back; actions reference a key by name and it is
 * injected at call time, only into requests to its bound hosts (#410).
 * Adding keys and changing hosts is owner-only, like the API.
 */
export function KeysSheet({
  open,
  onClose,
  orgId,
  actions,
  secrets,
  error,
  onRetry,
}: KeysSheetProps) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const permission = usePermission({
    agent: ["tools"],
    organization: ["update"],
  });
  const dialog = useSheet<{ replacing: VaultSecret | null }>();
  const [deleting, setDeleting] = useState<VaultSecret | null>(null);
  const [isAsking, setIsAsking] = useState(false);

  const remove = useMutation({
    mutationFn: (id: string) => deleteSecret(orgId, id),
    onSuccess: async () => {
      toast.add({
        title: t("agents.actions.secrets.deleted"),
        type: "success",
      });
      setIsAsking(false);
      await queryClient.invalidateQueries({ queryKey: secretsKey(orgId) });
    },
    // Shown translated in the dialog; skips the default raw-message toast.
    onError: () => undefined,
  });
  const usedIn = deleting
    ? actions
        .filter((action) => usesSecret(action, deleting.name))
        .map((action) => isolate(action.displayName))
    : [];

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent size="md">
        <SheetHeader>
          <SheetTitle className="text-base font-semibold">
            {t("agents.actions.secrets.title")}
          </SheetTitle>
          <SheetDescription>
            {t("agents.actions.secrets.description")}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          {secrets ? (
            <>
              {secrets.length > 0 ? (
                <ul className="divide-y">
                  {secrets.map((secret) => (
                    <KeyRow
                      key={secret.id}
                      orgId={orgId}
                      secret={secret}
                      canEditHosts={permission.allowed}
                      onReplace={() => dialog.show({ replacing: secret })}
                      onDelete={() => {
                        remove.reset();
                        setDeleting(secret);
                        setIsAsking(true);
                      }}
                    />
                  ))}
                </ul>
              ) : (
                <EmptyState
                  icon={<Icons.Key />}
                  title={t("agents.actions.secrets.empty")}
                  description={t("agents.actions.secrets.emptyHint")}
                />
              )}
              {permission.allowed ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={secrets.length > 0 ? "w-fit" : "mx-auto w-fit"}
                  onClick={() => dialog.show({ replacing: null })}
                >
                  <Icons.Plus aria-hidden />
                  {t("agents.actions.secrets.add")}
                </Button>
              ) : permission.isLoading ? null : (
                <p className="text-muted-foreground text-sm">
                  {t("agents.actions.secrets.ownerOnly")}
                </p>
              )}
            </>
          ) : isForbiddenError(error) ? (
            <p className="text-muted-foreground text-sm">
              {t("agents.actions.secrets.forbidden")}
            </p>
          ) : error ? (
            <LoadErrorRow
              title={t("agents.actions.secrets.loadError")}
              fix={errorText(error)}
              retryLabel={t("agents.retry")}
              onRetry={onRetry}
            />
          ) : (
            <div aria-busy="true" className="flex flex-col gap-6">
              <Bone className="h-16 w-full" />
              <Bone className="h-16 w-full" />
            </div>
          )}
        </SheetBody>
      </SheetContent>
      <KeyDialog
        key={dialog.key}
        open={dialog.isOpen}
        onClose={dialog.hide}
        orgId={orgId}
        secrets={secrets ?? []}
        replacing={dialog.value?.replacing}
      />
      <ConfirmDialog
        open={isAsking}
        onOpenChange={setIsAsking}
        title={t("agents.actions.secrets.deleteTitle", {
          name: isolate(deleting?.name ?? ""),
        })}
        description={[
          t("agents.actions.secrets.deleteDescription"),
          ...(usedIn.length > 0
            ? [
                t("agents.actions.secrets.usedHere", {
                  names: usedIn.join(" · "),
                }),
              ]
            : []),
        ].join("\n")}
        confirmLabel={t("common:delete")}
        destructive
        keepOpen
        pending={remove.isPending}
        error={remove.error ? errorText(remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </Sheet>
  );
}

function KeyRow({
  orgId,
  secret,
  canEditHosts,
  onReplace,
  onDelete,
}: {
  orgId: string;
  secret: VaultSecret;
  canEditHosts: boolean;
  onReplace: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const [isRefused, setIsRefused] = useState(false);
  // An integration's key belongs to that integration.
  const isOwn = canEditSecretHosts(secret.name);
  const fieldId = `key-hosts-${secret.id}`;

  const save = useMutation({
    mutationFn: (hosts: string[]) => updateSecretHosts(orgId, secret.id, hosts),
    onSuccess: async () => {
      toast.add({
        title: t("agents.actions.secrets.hostsSaved"),
        type: "success",
      });
      await queryClient.invalidateQueries({ queryKey: secretsKey(orgId) });
    },
    // Shown translated below; skips the default raw-message toast.
    onError: () => undefined,
  });
  const hosts =
    save.isPending && save.variables ? save.variables : secret.allowedHosts;
  const fault = isRefused
    ? t("agents.actions.secrets.hostsError")
    : save.error
      ? errorText(save.error)
      : null;

  return (
    <li className="flex flex-col gap-2 py-4 text-sm first:pt-0">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <LtrValue className="min-w-0 font-medium wrap-anywhere">
          {secret.name}
        </LtrValue>
        {isOwn ? (
          <div className="-me-2">
            <RowMenu name={secret.name}>
              <DropdownMenuItem onClick={onReplace}>
                <Icons.RotateCcw aria-hidden />
                {t("agents.actions.secrets.replace")}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <Icons.Trash aria-hidden />
                {t("common:delete")}
              </DropdownMenuItem>
            </RowMenu>
          </div>
        ) : (
          <span className="text-muted-foreground shrink-0 text-[0.8125rem]">
            {t("agents.actions.secrets.managed")}
          </span>
        )}
      </div>
      {isOwn && canEditHosts ? (
        <>
          <label
            htmlFor={`${fieldId}-input`}
            className="text-muted-foreground text-[0.8125rem]"
          >
            {t("agents.actions.secrets.hostsLabel")}
            <bdi className="sr-only"> {secret.name}</bdi>
          </label>
          <SavedChips
            value={hosts}
            itemDir="ltr"
            inputMode="url"
            maxItems={MAX_SECRET_HOSTS}
            placeholder={t("agents.actions.secrets.hostsPlaceholder")}
            id={`${fieldId}-input`}
            parse={(text) => {
              const host = normalizeSecretHost(text);
              setIsRefused(!host);
              return host;
            }}
            removeLabel={(host) =>
              t("agents.actions.secrets.removeHost", {
                host,
                name: secret.name,
              })
            }
            isInvalid={!!fault}
            describedBy={fieldId}
            onType={() => setIsRefused(false)}
            onChange={(next) => {
              if (next.join() !== hosts.join()) save.mutate(next);
            }}
          />
        </>
      ) : (
        <p className="text-muted-foreground flex flex-wrap gap-x-3">
          {hosts.map((host) => (
            <LtrValue key={host} className="wrap-anywhere">
              {host}
            </LtrValue>
          ))}
        </p>
      )}
      {fault ? (
        <p id={fieldId} role="alert" className="text-destructive">
          {fault}
        </p>
      ) : hosts.length === 0 ? (
        <p id={fieldId} className="text-warning">
          {t("agents.actions.secrets.noHosts")}
        </p>
      ) : null}
    </li>
  );
}
