"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { DEFAULT_WEBHOOK_EVENTS } from "@workspace/api/lib/webhook-defaults";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { DropdownMenuItem } from "@workspace/ui-web/dropdown-menu";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { Field, FieldError, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from "@workspace/ui-web/modal";
import {
  RecordActions,
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { ConfirmDialog } from "~/modules/common/confirm-dialog";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";
import { isolate } from "~/modules/common/records/format";
import { RowMenu } from "~/modules/common/records/row-menu";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { focusList } from "~/modules/organization/lib/focus-list";
import { LoadingStatus } from "~/modules/organization/members/loading-status";

import { PanelHead, PanelSkeleton } from "../section-panel";
import { CheckRows } from "./check-rows";
import { DeliveryLogSheet } from "./delivery-log";
import { SecretStep } from "./secret-step";
import {
  deliveriesQueryKey,
  EVENT_LABELS,
  hooksRoute,
  isWebhookEvent,
  WEBHOOK_EVENTS,
  webhooksQueryKey,
} from "./webhook-events";

import type { EndpointRow, WebhookEvent } from "./webhook-events";

const COLUMNS = "minmax(0,1.2fr) minmax(0,1fr) 2rem";
const URL_MAX = 2048;

/** Addresses that hear about events (issue #75). Owners add; admins look. */
export function WebhooksPanel({
  organizationId,
  canManage,
}: {
  organizationId: string;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const [isAdding, setIsAdding] = useState(false);
  const [logId, setLogId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<EndpointRow | null>(null);
  const query = useQuery({
    queryKey: webhooksQueryKey(organizationId),
    queryFn: () => unwrap(hooksRoute().$get({ param: { id: organizationId } })),
  });
  const sendTest = useSendTest(organizationId);

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("integrations.webhooks.loadError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <WebhooksSkeleton canManage={canManage} />
    );
  }

  const { endpoints } = query.data;
  const add = canManage ? (
    <Button
      type="button"
      className="max-sm:w-full"
      onClick={() => setIsAdding(true)}
    >
      <Icons.Plus aria-hidden />
      {t("integrations.webhooks.add")}
    </Button>
  ) : null;
  const test = (endpointId: string) => {
    setLogId(endpointId);
    sendTest.mutate(endpointId);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {endpoints.length > 0 ? (
        <>
          <PanelHead action={add}>
            {t("integrations.webhooks.description")}
          </PanelHead>
          <RecordList
            columns={COLUMNS}
            aria-label={t("integrations.webhooks.title")}
          >
            {endpoints.map((endpoint) => (
              <EndpointItem
                key={endpoint.id}
                endpoint={endpoint}
                onOpenLog={() => setLogId(endpoint.id)}
                onTest={canManage ? () => test(endpoint.id) : undefined}
                onDelete={canManage ? () => setDeleting(endpoint) : undefined}
              />
            ))}
          </RecordList>
        </>
      ) : (
        <EmptyState
          icon={<Icons.Webhook />}
          title={t("integrations.webhooks.empty")}
          description={t("integrations.webhooks.emptyHint")}
        >
          {add}
        </EmptyState>
      )}
      {/* Apart from its button: the first endpoint turns the empty panel into
          a list, and the window with its secret must outlive the change. */}
      <AddEndpoint
        organizationId={organizationId}
        open={isAdding}
        onOpenChange={setIsAdding}
      />
      <DeliveryLogSheet
        organizationId={organizationId}
        endpoint={endpoints.find(({ id }) => id === logId)}
        isSending={sendTest.isPending}
        onTest={canManage ? test : undefined}
        onClose={() => setLogId(null)}
      />
      <DeleteEndpoint
        organizationId={organizationId}
        endpoint={deleting}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}

export function WebhooksSkeleton({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation("dashboard");
  return (
    <LoadingStatus>
      <PanelSkeleton
        columns={COLUMNS}
        cells={1}
        text={t("integrations.webhooks.description")}
        hasAction={canManage}
      />
    </LoadingStatus>
  );
}

/** The whole row opens the delivery log. */
function EndpointItem({
  endpoint,
  onOpenLog,
  onTest,
  onDelete,
}: {
  endpoint: EndpointRow;
  onOpenLog: () => void;
  onTest?: () => void;
  onDelete?: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const url = isolate(endpoint.url);
  return (
    <RecordRow data-endpoint-id={endpoint.id}>
      <RecordLink
        aria-label={`${t("integrations.webhooks.log")}: ${url}`}
        title={endpoint.url}
        render={
          <button type="button" aria-haspopup="dialog" onClick={onOpenLog}>
            <bdi
              dir="ltr"
              className="inline-block max-w-full align-bottom max-md:line-clamp-2 max-md:break-all max-md:whitespace-normal md:truncate"
            >
              {endpoint.url}
            </bdi>
          </button>
        }
      />
      <RecordCell phone="below" className="text-pretty whitespace-normal">
        {endpoint.enabled ? null : (
          <StatusDot className="text-foreground me-3 max-md:text-xs">
            {t("integrations.webhooks.disabled")}
          </StatusDot>
        )}
        {endpoint.events
          .map((event) =>
            isWebhookEvent(event) ? t(EVENT_LABELS[event]) : event,
          )
          .join(" · ")}
      </RecordCell>
      {onTest && onDelete ? (
        <RecordActions className="max-md:row-span-2">
          <RowMenu name={url}>
            <DropdownMenuItem onClick={onTest}>
              {t("integrations.webhooks.test")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onOpenLog}>
              {t("integrations.webhooks.log")}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              {t("integrations.webhooks.delete")}
            </DropdownMenuItem>
          </RowMenu>
        </RecordActions>
      ) : (
        <Icons.ChevronRight
          aria-hidden
          className="text-muted-foreground size-4 justify-self-end max-md:col-start-2 max-md:row-span-2 max-md:row-start-1 rtl:-scale-x-100"
        />
      )}
    </RecordRow>
  );
}

/** Queues a test event. The open log shows it from there. */
function useSendTest(organizationId: string) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (endpointId: string) =>
      unwrap(
        hooksRoute()[":endpointId"].test.$post({
          param: { id: organizationId, endpointId },
        }),
      ),
    onSuccess: (_, endpointId) => {
      toast.add({
        title: t("integrations.webhooks.testQueued"),
        type: "success",
      });
      return queryClient.invalidateQueries({
        queryKey: deliveriesQueryKey(organizationId, endpointId),
      });
    },
    onError: () => toast.add({ title: t("integrations.error"), type: "error" }),
  });
}

function DeleteEndpoint({
  organizationId,
  endpoint,
  onClose,
}: {
  organizationId: string;
  endpoint: EndpointRow | null;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  /** The last one stays while the question fades out. */
  const [shown, setShown] = useState(endpoint);
  if (endpoint && endpoint !== shown) setShown(endpoint);
  const remove = useMutation({
    mutationFn: (endpointId: string) =>
      unwrap(
        hooksRoute()[":endpointId"].$delete({
          param: { id: organizationId, endpointId },
        }),
      ),
    // Said in the question itself, which stays open.
    onError: () => undefined,
    onSuccess: async () => {
      onClose();
      await queryClient.invalidateQueries({
        queryKey: webhooksQueryKey(organizationId),
      });
      focusList();
    },
  });
  return (
    <ConfirmDialog
      open={endpoint !== null}
      onOpenChange={(next) => {
        if (next) return;
        onClose();
        remove.reset();
      }}
      title={t("integrations.webhooks.deleteTitle")}
      description={[
        shown && isolate(shown.url),
        t("integrations.webhooks.deleteBody"),
      ]
        .filter(Boolean)
        .join("\n")}
      confirmLabel={t("integrations.webhooks.delete")}
      destructive
      keepOpen
      pending={remove.isPending}
      error={remove.isError ? t("integrations.error") : null}
      onConfirm={() => endpoint && remove.mutate(endpoint.id)}
    />
  );
}

/** Asks for the address and its events, then shows the secret this once. */
function AddEndpoint({
  organizationId,
  open,
  onOpenChange,
}: {
  organizationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("dashboard");
  const [made, setMade] = useState<{ url: string; secret: string } | null>(
    null,
  );
  // With the secret on show, a click beside the window must not lose it.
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
            title={t("integrations.webhooks.createdTitle")}
            label={isolate(made.url)}
            value={made.secret}
            onDone={() => onOpenChange(false)}
          />
        ) : (
          <AddEndpointForm organizationId={organizationId} onMade={setMade} />
        )}
      </ModalContent>
    </Modal>
  );
}

const isHttpsUrl = (value: string) =>
  URL.canParse(value) && new URL(value).protocol === "https:";

function AddEndpointForm({
  organizationId,
  onMade,
}: {
  organizationId: string;
  onMade: (endpoint: { url: string; secret: string }) => void;
}) {
  const { t } = useTranslation(["dashboard", "common"]);
  const id = useId();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<WebhookEvent[]>([
    ...DEFAULT_WEBHOOK_EVENTS,
  ]);
  const [isChecked, setIsChecked] = useState(false);
  const create = useMutation({
    gcTime: 0,
    mutationFn: (address: string) =>
      unwrap(
        hooksRoute().$post({
          param: { id: organizationId },
          json: { url: address, events },
        }),
      ),
    // Said in the window itself. It may be there all the same: the list tells.
    onError: () => {
      void queryClient.invalidateQueries({
        queryKey: webhooksQueryKey(organizationId),
      });
    },
    onSuccess: ({ secret }, address) => {
      onMade({ url: address, secret });
      void queryClient.invalidateQueries({
        queryKey: webhooksQueryKey(organizationId),
      });
    },
  });
  const refusal =
    create.error instanceof RecordsApiError ? create.error : undefined;
  const status = refusal?.status;
  // The server also refuses private addresses.
  const isUrlRefused =
    (isChecked && !isHttpsUrl(url.trim())) || status === 400 || status === 422;

  return (
    <>
      <ModalHeader>
        <ModalTitle>{t("integrations.webhooks.add")}</ModalTitle>
        <ModalDescription>
          {t("integrations.webhooks.description")}
        </ModalDescription>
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
            const address = url.trim();
            if (isHttpsUrl(address) && events.length > 0) {
              create.mutate(address);
            }
          }}
        >
          <Field data-invalid={isUrlRefused}>
            <FieldLabel htmlFor={id}>
              {t("integrations.webhooks.url")}
            </FieldLabel>
            <Input
              id={id}
              type="url"
              dir="ltr"
              inputMode="url"
              autoComplete="off"
              value={url}
              maxLength={URL_MAX}
              disabled={create.isPending}
              placeholder="https://example.com/webhooks/baynun"
              aria-invalid={isUrlRefused}
              aria-describedby={isUrlRefused ? `${id}-error` : undefined}
              onChange={(event) => {
                setUrl(event.target.value);
                setIsChecked(false);
                if (create.isError) create.reset();
              }}
            />
            {isUrlRefused ? (
              <FieldError id={`${id}-error`}>
                {t("integrations.webhooks.invalidUrl")}
              </FieldError>
            ) : null}
          </Field>
          <CheckRows
            legend={t("integrations.webhooks.events.legend")}
            options={WEBHOOK_EVENTS.map((event) => ({
              value: event,
              label: t(EVENT_LABELS[event]),
            }))}
            selected={events}
            disabled={create.isPending}
            error={
              isChecked && events.length === 0
                ? t("integrations.webhooks.events.required")
                : null
            }
            onChange={setEvents}
          />
          {create.isError && !isUrlRefused ? (
            <p role="alert" className="text-destructive text-sm">
              {t(
                refusal?.code === "webhooks.duplicate"
                  ? "integrations.webhooks.duplicate"
                  : status === 409
                    ? "integrations.webhooks.limit"
                    : "integrations.error",
              )}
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
          {t("integrations.webhooks.add")}
        </Button>
      </ModalFooter>
    </>
  );
}
