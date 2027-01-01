"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { api } from "~/lib/api/client";
import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";
import { formatDate, isolate } from "~/modules/common/records/format";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { focusList } from "~/modules/organization/lib/focus-list";
import { LoadingStatus } from "~/modules/organization/members/loading-status";

import {
  API_KEY_EXPIRY_OPTIONS,
  apiKeyExpiryStatus,
  apiKeyScopeOptions,
  DEFAULT_API_KEY_EXPIRY,
  isApiKeyExpiryOption,
  toExpiresInDays,
} from "../api-key-scopes";
import { PanelHead, PanelSkeleton } from "../section-panel";
import { CheckRows } from "./check-rows";
import { SecretStep } from "./secret-step";

import type { ApiKeyExpiryOption, ApiKeyScope } from "../api-key-scopes";
import type { InferResponseType } from "hono/client";

const OPENAPI_PATH = "/api/v1/openapi.json";
const NAME_MAX = 100;

const SCOPE_LABEL_KEYS = {
  "messages:send": "messagesSend",
  "webhooks:manage": "webhooksManage",
  "agents:read": "agentsRead",
  "knowledge:write": "knowledgeWrite",
  "stats:read": "statsRead",
} as const satisfies Record<ApiKeyScope, string>;
const EXPIRY_LABEL_KEYS = {
  "30": "days30",
  "90": "days90",
  "365": "days365",
  never: "never",
} as const satisfies Record<ApiKeyExpiryOption, string>;

/** No answer, or a broken server: what was asked for may have been done. */
const isAnswerLost = (error: Error) =>
  !(error instanceof RecordsApiError) || error.status >= 500;

const keysRoute = () => api.organizations[":id"]["api-keys"];

type ApiKeyRow = InferResponseType<
  ReturnType<typeof keysRoute>["$get"],
  200
>["keys"][number];

const keysQueryKey = (organizationId: string) =>
  ["integrations", organizationId, "keys"] as const;

const columnsFor = (canManage: boolean) =>
  `minmax(0,1.3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.1fr)${canManage ? " 4.5rem" : ""}`;

/** Keys for the public API (issue #75). Owners make them; admins look. */
export function ApiKeysPanel({
  organizationId,
  canManage,
  isZapierEnabled,
}: {
  organizationId: string;
  canManage: boolean;
  isZapierEnabled: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const headers = useHeaders();
  const [isCreating, setIsCreating] = useState(false);
  const query = useQuery({
    queryKey: keysQueryKey(organizationId),
    queryFn: () => unwrap(keysRoute().$get({ param: { id: organizationId } })),
  });

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("integrations.keys.loadError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <ApiKeysSkeleton canManage={canManage} />
    );
  }

  const { keys } = query.data;
  const create = canManage ? (
    <Button
      type="button"
      className="max-sm:w-full"
      onClick={() => setIsCreating(true)}
    >
      <Icons.Plus aria-hidden />
      {t("integrations.keys.create")}
    </Button>
  ) : null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {keys.length > 0 ? (
        <>
          <PanelHead action={create}>
            {t("integrations.keys.description")} <DocsLink />
          </PanelHead>
          <RecordList
            columns={columnsFor(canManage)}
            headers={canManage ? [...headers, null] : headers}
            aria-label={t("integrations.keys.title")}
          >
            {[...keys].sort(byRevoked).map((key) => (
              <ApiKeyItem
                key={key.id}
                organizationId={organizationId}
                apiKey={key}
                canManage={canManage}
              />
            ))}
          </RecordList>
        </>
      ) : (
        <EmptyState
          icon={<Icons.Key />}
          title={t("integrations.keys.empty")}
          description={t("integrations.keys.description")}
        >
          {create}
          <DocsLink />
        </EmptyState>
      )}
      {/* Apart from its button: the first key turns the empty panel into a
          list, and the window with that key must outlive the change. */}
      <CreateKey
        organizationId={organizationId}
        isZapierEnabled={isZapierEnabled}
        open={isCreating}
        onOpenChange={setIsCreating}
      />
    </div>
  );
}

/** Keys that still work come first; the rest keep the order they came in. */
const byRevoked = (a: ApiKeyRow, b: ApiKeyRow) =>
  Number(a.revokedAt !== null) - Number(b.revokedAt !== null);

function useHeaders() {
  const { t } = useTranslation("dashboard");
  return [
    t("integrations.keys.columns.name"),
    t("integrations.keys.columns.key"),
    t("integrations.keys.columns.lastUsed"),
    t("integrations.keys.expiry.label"),
  ];
}

export function ApiKeysSkeleton({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation("dashboard");
  return (
    <LoadingStatus>
      <PanelSkeleton
        columns={columnsFor(canManage)}
        cells={3}
        headers={useHeaders()}
        text={`${t("integrations.keys.description")} ${t("integrations.keys.docs")}`}
        hasAction={canManage}
      />
    </LoadingStatus>
  );
}

function DocsLink() {
  const { t } = useTranslation("dashboard");
  return (
    <a
      href={OPENAPI_PATH}
      target="_blank"
      rel="noreferrer"
      className="text-primary focus-visible:outline-ring inline-flex min-h-6 items-center rounded-sm underline-offset-4 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid"
    >
      {t("integrations.keys.docs")}
    </a>
  );
}

function ApiKeyItem({
  organizationId,
  apiKey,
  canManage,
}: {
  organizationId: string;
  apiKey: ApiKeyRow;
  canManage: boolean;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const isRevoked = apiKey.revokedAt !== null;
  const isExpired =
    apiKey.expiresAt !== null &&
    apiKeyExpiryStatus(apiKey.expiresAt) === "expired";
  const lastUsed = apiKey.lastUsedAt
    ? formatRelativeTime(apiKey.lastUsedAt, i18n.language)
    : null;
  return (
    <RecordRow className={isRevoked ? "text-muted-foreground" : undefined}>
      <div className="min-w-0 font-medium wrap-anywhere">
        <bdi>{apiKey.name}</bdi>
      </div>
      <RecordCell phone="below">
        <LtrValue className="font-mono text-xs">{apiKey.prefix}…</LtrValue>
      </RecordCell>
      <RecordCell phone="below">
        {lastUsed === null ? (
          t("integrations.keys.neverUsed")
        ) : (
          <>
            {/* A phone has no column names. */}
            <span className="md:hidden">
              {t("integrations.keys.lastUsed", { time: lastUsed })}
            </span>
            <span className="max-md:hidden">{lastUsed}</span>
          </>
        )}
      </RecordCell>
      <RecordCell phone="below">
        <Validity apiKey={apiKey} />
      </RecordCell>
      {canManage ? (
        <RecordActions className="max-md:row-span-4 max-md:self-start">
          {/* One that ran out opens nothing any more: nothing to revoke. */}
          {isRevoked || isExpired ? null : (
            <RevokeKey organizationId={organizationId} apiKey={apiKey} />
          )}
        </RecordActions>
      ) : null}
    </RecordRow>
  );
}

/** Until when a key works. A state that needs a look has a dot and a word. */
function Validity({ apiKey }: { apiKey: ApiKeyRow }) {
  const { t, i18n } = useTranslation("dashboard");
  if (apiKey.revokedAt !== null) {
    return (
      <StatusDot className="max-md:text-xs">
        {t("integrations.keys.revokedBadge")}
      </StatusDot>
    );
  }
  if (apiKey.expiresAt === null) {
    return (
      <>
        <span className="md:hidden">
          {t("integrations.keys.expiry.neverExpires")}
        </span>
        <span className="max-md:hidden">
          {t("integrations.keys.expiry.options.never")}
        </span>
      </>
    );
  }
  const date = formatDate(apiKey.expiresAt, i18n.language);
  const status = apiKeyExpiryStatus(apiKey.expiresAt);
  if (status === "soon" || status === "expired") {
    return (
      <span className="flex flex-col">
        <StatusDot
          tone={status === "soon" ? "warning" : "danger"}
          className="text-foreground max-md:text-xs"
        >
          {t(`integrations.keys.expiry.${status}Badge`)}
        </StatusDot>
        <span className="text-xs">{date}</span>
      </span>
    );
  }
  return (
    <>
      <span className="md:hidden">
        {t("integrations.keys.expiry.expiresOn", { date })}
      </span>
      <span className="max-md:hidden">{date}</span>
    </>
  );
}

function RevokeKey({
  organizationId,
  apiKey,
}: {
  organizationId: string;
  apiKey: ApiKeyRow;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const [isOpen, setIsOpen] = useState(false);
  const revoke = useMutation({
    mutationFn: () =>
      unwrap(
        keysRoute()[":keyId"].$delete({
          param: { id: organizationId, keyId: apiKey.id },
        }),
      ),
    // Said in the question itself, which stays open.
    onError: () => undefined,
    // The row says it too by the time the message does.
    onSuccess: async () => {
      setIsOpen(false);
      await queryClient.invalidateQueries({
        queryKey: keysQueryKey(organizationId),
      });
      toast.add({ title: t("integrations.keys.revoked"), type: "success" });
      focusList();
    },
  });
  return (
    <ConfirmDialog
      open={isOpen}
      onOpenChange={(next) => {
        setIsOpen(next);
        if (!next) revoke.reset();
      }}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          className="md:-me-3"
          aria-label={`${t("integrations.keys.revoke")} ${isolate(apiKey.name)}`}
        >
          {t("integrations.keys.revoke")}
        </Button>
      }
      title={t("integrations.keys.revokeTitle", { name: isolate(apiKey.name) })}
      description={t("integrations.keys.revokeBody")}
      confirmLabel={t("integrations.keys.revoke")}
      destructive
      keepOpen
      pending={revoke.isPending}
      error={revoke.isError ? t("integrations.error") : null}
      onConfirm={() => revoke.mutate()}
    />
  );
}

/** Asks for the key's name and rights, then shows the key this once. */
function CreateKey({
  organizationId,
  isZapierEnabled,
  open,
  onOpenChange,
}: {
  organizationId: string;
  isZapierEnabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [made, setMade] = useState<{ name: string; secret: string } | null>(
    null,
  );
  // With the key on show, a click beside the window must not lose it.
  const handleOpenChange = (next: boolean) => {
    if (!made) onOpenChange(next);
  };

  return (
    <Modal
      open={open}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        setMade(null);
        focusList();
      }}
      dialog={{ onOpenChange: handleOpenChange }}
      drawer={{ onOpenChange: handleOpenChange }}
    >
      <ModalContent dialog={{ showCloseButton: !made }}>
        {made ? (
          <SecretStep
            title={t("integrations.keys.createdTitle")}
            label={isolate(made.name)}
            value={made.secret}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <CreateKeyForm
            organizationId={organizationId}
            isZapierEnabled={isZapierEnabled}
            onMade={setMade}
          />
        )}
      </ModalContent>
    </Modal>
  );
}

function CreateKeyForm({
  organizationId,
  isZapierEnabled,
  onMade,
}: {
  organizationId: string;
  isZapierEnabled: boolean;
  onMade: (key: { name: string; secret: string }) => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>(["messages:send"]);
  const [expiry, setExpiry] = useState<ApiKeyExpiryOption>(
    DEFAULT_API_KEY_EXPIRY,
  );
  const [isChecked, setIsChecked] = useState(false);
  const create = useMutation({
    gcTime: 0,
    mutationFn: (keyName: string) =>
      unwrap(
        keysRoute().$post({
          param: { id: organizationId },
          json: {
            name: keyName,
            scopes,
            expiresInDays: toExpiresInDays(expiry),
          },
        }),
      ),
    // Said above the buttons. The key may exist all the same: the list tells.
    onError: () => {
      void queryClient.invalidateQueries({
        queryKey: keysQueryKey(organizationId),
      });
    },
    onSuccess: ({ secret }, keyName) => {
      onMade({ name: keyName, secret });
      void queryClient.invalidateQueries({
        queryKey: keysQueryKey(organizationId),
      });
    },
  });
  const isNameMissing = isChecked && !name.trim();
  const isUnsure = create.isError && isAnswerLost(create.error);
  const expiryItems = API_KEY_EXPIRY_OPTIONS.map((value) => ({
    value,
    label: t(`integrations.keys.expiry.options.${EXPIRY_LABEL_KEYS[value]}`),
  }));

  return (
    <>
      <ModalHeader>
        <ModalTitle>{t("integrations.keys.create")}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <form
          id={`${id}-form`}
          noValidate
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (create.isPending) return;
            setIsChecked(true);
            if (name.trim() && scopes.length > 0) create.mutate(name.trim());
          }}
        >
          <Field data-invalid={isNameMissing}>
            <FieldLabel htmlFor={id}>{t("integrations.keys.name")}</FieldLabel>
            <Input
              id={id}
              dir="auto"
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              disabled={create.isPending}
              placeholder={t("integrations.keys.namePlaceholder")}
              aria-invalid={isNameMissing}
              aria-describedby={isNameMissing ? `${id}-error` : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {isNameMissing ? (
              <FieldError id={`${id}-error`}>
                {t("integrations.keys.nameRequired")}
              </FieldError>
            ) : null}
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-expiry`}>
              {t("integrations.keys.expiry.label")}
            </FieldLabel>
            <Select
              items={expiryItems}
              value={expiry}
              disabled={create.isPending}
              onValueChange={(next) => {
                if (isApiKeyExpiryOption(next)) setExpiry(next);
              }}
            >
              <SelectTrigger id={`${id}-expiry`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {expiryItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <CheckRows
            legend={t("integrations.keys.scopes.label")}
            options={apiKeyScopeOptions(isZapierEnabled).map((scope) => ({
              value: scope,
              label: t(`integrations.keys.scopes.${SCOPE_LABEL_KEYS[scope]}`),
            }))}
            selected={scopes}
            disabled={create.isPending}
            error={
              isChecked && scopes.length === 0
                ? t("integrations.keys.scopesRequired")
                : null
            }
            onChange={setScopes}
          />
          {create.isError ? (
            <p role="alert" className="text-destructive text-sm">
              {isUnsure
                ? t("integrations.keys.unsure", {
                    name: isolate(create.variables),
                  })
                : t("integrations.error")}
            </p>
          ) : null}
        </form>
      </ModalBody>
      <ModalFooter>
        <ModalClose
          render={
            <Button type="button" variant="outline" disabled={create.isPending}>
              {t("common:cancel")}
            </Button>
          }
        />
        <Button type="submit" form={`${id}-form`} disabled={create.isPending}>
          {create.isPending ? <Spinner /> : null}
          {t("integrations.keys.create")}
        </Button>
      </ModalFooter>
    </>
  );
}
