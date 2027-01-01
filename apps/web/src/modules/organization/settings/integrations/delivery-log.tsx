"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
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
import { Spinner } from "@workspace/ui-web/spinner";
import { StatusDot } from "@workspace/ui-web/status-dot";

import { unwrap } from "~/modules/common/records/errors";
import { LtrValue } from "~/modules/common/records/values";
import { LoadErrorRow } from "~/modules/common/states/load-error-row";
import { Bone } from "~/modules/common/states/skeletons";
import { formatRelativeTime } from "~/modules/inbox/lib/format";
import { LoadingStatus } from "~/modules/organization/members/loading-status";

import { deliveriesQueryKey, hooksRoute } from "./webhook-events";

import type { DeliveryRow, EndpointRow } from "./webhook-events";

/** Pending deliveries settle within seconds; an open log stays current. */
const REFRESH_MS = 5_000;

interface DeliveryLogProps {
  readonly organizationId: string;
  readonly isSending: boolean;
  /** Only for who may send a test. */
  readonly onTest?: (endpointId: string) => void;
}

/** What one endpoint was sent, and how that went. */
export function DeliveryLogSheet({
  endpoint,
  onClose,
  ...props
}: DeliveryLogProps & {
  readonly endpoint: EndpointRow | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const popup = useRef<HTMLDivElement>(null);
  /** The last one stays while the sheet slides out. */
  const [shown, setShown] = useState(endpoint);
  if (endpoint && endpoint !== shown) setShown(endpoint);

  return (
    <Sheet open={!!endpoint} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        ref={popup}
        size="sm"
        initialFocus={popup}
        finalFocus={() =>
          [...document.querySelectorAll<HTMLElement>("[data-endpoint-id]")]
            .find((row) => row.dataset.endpointId === shown?.id)
            ?.querySelector<HTMLElement>("[data-slot=record-link]") ?? true
        }
      >
        {shown ? (
          <>
            <SheetHeader>
              <SheetTitle className="text-base font-semibold sm:py-1">
                {t("integrations.webhooks.log")}
              </SheetTitle>
              <SheetDescription>
                <LtrValue>{shown.url}</LtrValue>
              </SheetDescription>
            </SheetHeader>
            <SheetBody className="pb-6">
              <DeliveryLog key={shown.id} {...props} endpointId={shown.id} />
            </SheetBody>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function DeliveryLog({
  organizationId,
  endpointId,
  isSending,
  onTest,
}: DeliveryLogProps & { readonly endpointId: string }) {
  const { t } = useTranslation("dashboard");
  const query = useQuery({
    queryKey: deliveriesQueryKey(organizationId, endpointId),
    refetchInterval: REFRESH_MS,
    queryFn: () =>
      unwrap(
        hooksRoute()[":endpointId"].deliveries.$get({
          param: { id: organizationId, endpointId },
        }),
      ),
  });

  if (!query.data) {
    return query.isError ? (
      <LoadErrorRow
        title={t("integrations.webhooks.logError")}
        retryLabel={t("records.retry")}
        onRetry={() => query.refetch()}
      />
    ) : (
      <LoadingStatus>
        <div aria-hidden className="divide-border divide-y">
          {["w-32", "w-24", "w-36"].map((width) => (
            <div key={width} className="flex h-15.5 items-center">
              <Bone className={`h-3 rounded-full ${width}`} />
            </div>
          ))}
        </div>
      </LoadingStatus>
    );
  }

  const test = onTest ? (
    <Button
      type="button"
      variant="outline"
      disabled={isSending}
      onClick={() => onTest(endpointId)}
    >
      {isSending ? <Spinner /> : null}
      {t("integrations.webhooks.test")}
    </Button>
  ) : null;
  const { deliveries } = query.data;

  if (deliveries.length === 0) {
    return (
      <EmptyState
        icon={<Icons.Webhook />}
        title={t("integrations.webhooks.logEmpty")}
      >
        {test}
      </EmptyState>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="text-muted-foreground flex-1 basis-52 text-pretty">
          {t("integrations.webhooks.retries")}
        </p>
        {test}
      </div>
      <ul
        className="divide-border divide-y border-t"
        aria-label={t("integrations.webhooks.log")}
      >
        {deliveries.map((delivery) => (
          <DeliveryItem key={delivery.id} delivery={delivery} />
        ))}
      </ul>
    </>
  );
}

function DeliveryItem({ delivery }: { delivery: DeliveryRow }) {
  const { t, i18n } = useTranslation("dashboard");
  const answer = delivery.lastStatusCode
    ? `HTTP ${delivery.lastStatusCode}`
    : delivery.lastError;
  return (
    <li className="flex flex-col gap-0.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <DeliveryStatus delivery={delivery} />
        <span className="text-muted-foreground shrink-0 text-xs">
          {formatRelativeTime(delivery.createdAt, i18n.language)}
        </span>
      </div>
      <p className="text-muted-foreground text-xs wrap-anywhere">
        <LtrValue className="font-mono">{delivery.type}</LtrValue>
        {delivery.attempts > 0
          ? ` · ${t("integrations.webhooks.attempts", { count: delivery.attempts })}`
          : null}
        {answer ? (
          <>
            {" · "}
            <LtrValue>{answer}</LtrValue>
          </>
        ) : null}
      </p>
    </li>
  );
}

const STATUS_TONES = {
  delivered: "success",
  dead: "danger",
  pending: "neutral",
} as const satisfies Record<DeliveryRow["status"], string>;

function DeliveryStatus({ delivery }: { delivery: DeliveryRow }) {
  const { t } = useTranslation("dashboard");
  const label = t(`integrations.webhooks.status.${delivery.status}`);
  // Not tried yet: it is on its way right now, not waiting for a retry.
  if (delivery.status === "pending" && delivery.attempts === 0) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Spinner aria-hidden className="size-3.5" />
        {label}
      </span>
    );
  }
  return <StatusDot tone={STATUS_TONES[delivery.status]}>{label}</StatusDot>;
}
