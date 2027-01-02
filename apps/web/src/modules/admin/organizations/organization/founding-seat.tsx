"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { isAPIError } from "@workspace/api/utils";
import { isKey, useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { ErrorRetry } from "@workspace/ui-web/error-retry";
import {
  Modal,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTrigger,
} from "@workspace/ui-web/modal";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { admin } from "~/modules/admin/lib/api";

import type { FoundingSeatState } from "~/modules/admin/lib/api";

interface FoundingSeatProps {
  readonly id: string;
}

const stateOf = (seat: FoundingSeatState) => {
  if (seat.isUsed) return "used";
  if (seat.isPaying) return "paying";
  if (seat.isGranted) return seat.isOpen ? "granted" : "expired";
  if (!seat.isOpen) return "closed";
  if (seat.isReserved) return "reserved";
  return seat.taken >= seat.limit ? "full" : "none";
};

/** Staff grant or take back the store's Founding-50 seat (#1033). */
export const FoundingSeat = ({ id }: FoundingSeatProps) => {
  const { t, i18n } = useTranslation(["admin", "billing", "common"]);
  const queryClient = useQueryClient();
  const query = admin.queries.organizations.getFoundingSeat({ id });
  const { data: seat, isError, refetch } = useQuery(query);
  const [isConfirming, setIsConfirming] = useState(false);

  const handleDone = (title: string) => (next: FoundingSeatState) => {
    queryClient.setQueryData(query.queryKey, next);
    setIsConfirming(false);
    toast.add({ title, type: "success" });
  };
  const handleError = async (error: Error) => {
    const code = isAPIError(error.cause) ? error.cause.code : undefined;
    toast.add({
      title: code && isKey(code, i18n, "billing") ? t(code) : error.message,
      type: "error",
    });
    setIsConfirming(false);
    // Another admin or the store may have changed it meanwhile.
    await queryClient.invalidateQueries({ queryKey: query.queryKey });
  };
  const grant = useMutation({
    ...admin.mutations.organizations.founding.grant,
    onSuccess: handleDone(
      t("organizations.organization.founding.grant.success"),
    ),
    onError: handleError,
  });
  const withdraw = useMutation({
    ...admin.mutations.organizations.founding.withdraw,
    onSuccess: handleDone(
      t("organizations.organization.founding.withdraw.success"),
    ),
    onError: handleError,
  });

  if (!seat && isError) {
    return (
      <ErrorRetry
        title={t("organizations.organization.founding.error.title")}
        retryLabel={t("organizations.organization.founding.error.retry")}
        onRetry={() => refetch()}
      />
    );
  }

  const state = seat ? stateOf(seat) : null;
  const planKey = `plan.${seat?.planId ?? ""}.name`;

  return (
    <section
      aria-labelledby="founding-seat-title"
      data-testid="founding-seat"
      className="bg-card flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
    >
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <h2 id="founding-seat-title" className="text-base font-semibold">
          {t("organizations.organization.founding.title")}
        </h2>
        {seat && state ? (
          <div aria-live="polite" className="flex flex-col gap-1">
            <p className="text-sm">
              {t(`organizations.organization.founding.state.${state}`, {
                plan: isKey(planKey, i18n, "billing")
                  ? t(planKey, { ns: "billing" })
                  : (seat.planId ?? ""),
                date: seat.endsAt
                  ? new Date(seat.endsAt).toLocaleDateString(i18n.language, {
                      dateStyle: "long",
                    })
                  : "",
              })}
            </p>
            <p className="text-muted-foreground text-sm tabular-nums">
              {t("organizations.organization.founding.taken", {
                taken: seat.taken,
                limit: seat.limit,
              })}
            </p>
          </div>
        ) : (
          <Spinner
            aria-label={t("organizations.organization.founding.loading")}
          />
        )}
      </div>

      {(state === "none" || state === "reserved") && (
        <Button
          variant="outline"
          disabled={grant.isPending}
          onClick={() => grant.mutate({ id })}
        >
          {grant.isPending && <Spinner />}
          {t("organizations.organization.founding.grant.action")}
        </Button>
      )}
      {seat?.isGranted && (
        <Modal
          open={isConfirming}
          drawer={{ onOpenChange: setIsConfirming }}
          dialog={{ onOpenChange: setIsConfirming }}
        >
          <ModalTrigger
            render={
              <Button variant="outline">
                {t("organizations.organization.founding.withdraw.action")}
              </Button>
            }
          />
          <ModalContent>
            <ModalHeader className="max-md:items-start max-md:text-start">
              <ModalTitle>
                {t("organizations.organization.founding.withdraw.title")}
              </ModalTitle>
              <ModalDescription>
                {t("organizations.organization.founding.withdraw.description")}
              </ModalDescription>
            </ModalHeader>
            <ModalFooter>
              <ModalClose
                render={
                  <Button variant="outline" type="button">
                    {t("common:cancel")}
                  </Button>
                }
              />
              <Button
                variant="destructive"
                disabled={withdraw.isPending}
                onClick={() => withdraw.mutate({ id })}
              >
                {withdraw.isPending && <Spinner />}
                {t("organizations.organization.founding.withdraw.action")}
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>
      )}
    </section>
  );
};
