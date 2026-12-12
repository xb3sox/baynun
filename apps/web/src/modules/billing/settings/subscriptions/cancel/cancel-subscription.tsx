"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { CANCEL_DETAILS_MAX_LENGTH, CancelReason } from "@workspace/billing";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Label } from "@workspace/ui-web/label";
import { RadioGroup, RadioGroupItem } from "@workspace/ui-web/radio-group";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { formatSar, riyadhDate } from "~/modules/billing/invoices/format";
import { billing } from "~/modules/billing/lib/api";

type Step = "survey" | "offer" | "confirm";

const REASONS = Object.values(CancelReason);

const isReason = (value: unknown): value is CancelReason =>
  REASONS.includes(value as CancelReason);

/**
 * The cancel flow (issue #585): one exit-survey reason, then a cheaper plan
 * for a store leaving over price (where the provider can renew at one),
 * then the cancel. Hidden for members who cannot manage billing (the API
 * answers 403 to them).
 */
export const CancelSubscription = ({
  referenceId,
  subscriptionId,
}: {
  referenceId: string;
  subscriptionId: string;
}) => {
  const { t, i18n } = useTranslation("billing");
  const router = useRouter();
  const queryClient = useQueryClient();
  const query = billing.queries.cancel.options({
    referenceId,
    subscriptionId,
  });
  const options = useQuery(query);

  const [isOpen, setIsOpen] = useState(false);
  const [step, setStep] = useState<Step>("survey");
  const [reason, setReason] = useState<CancelReason | null>(null);
  const [details, setDetails] = useState("");
  const ids = { reason: useId(), details: useId() };

  const submit = useMutation({
    ...billing.mutations.cancel.create,
    onSuccess: async (result) => {
      setIsOpen(false);
      await queryClient.invalidateQueries(query);
      if (result.url) {
        toast.add({ title: t("settings.cancel.portal"), type: "info" });
        router.push(result.url);
        return;
      }
      toast.add({
        title:
          result.outcome === "downgraded"
            ? t("settings.cancel.downgraded", {
                plan: planName,
                date: riyadhDate(result.periodEndsAt),
              })
            : t("settings.cancel.canceled", {
                date: riyadhDate(result.periodEndsAt),
              }),
        type: "success",
      });
      router.refresh();
    },
    onError: (error) => toast.add({ title: error.message, type: "error" }),
  });

  if (!options.data) return null;

  const { cancellation, offers, periodEndsAt } = options.data;
  const date = riyadhDate(periodEndsAt);
  const offer = offers.downgrade;
  const planName = offer ? t(`plan.${offer.planId}.name`) : "";

  if (cancellation?.outcome === "canceled") {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {t("settings.cancel.endsOn", { date })}
      </p>
    );
  }

  const isDetailsMissing = reason === CancelReason.OTHER && !details.trim();
  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) setStep("survey");
  };
  const handleContinue = () => {
    setStep(reason === CancelReason.PRICE && offer ? "offer" : "confirm");
  };
  const send = (accept?: "downgrade") => {
    if (!reason) return;
    submit.mutate({
      json: {
        referenceId,
        subscriptionId,
        reason,
        ...(reason === CancelReason.OTHER ? { details: details.trim() } : {}),
        ...(accept ? { accept } : {}),
        locale: i18n.language,
        redirectUrl: window.location.href,
      },
    });
  };

  return (
    <>
      {cancellation?.outcome === "downgraded" && (
        <p className="text-muted-foreground text-sm" role="status">
          {t("settings.cancel.downgradesOn", { date })}
        </p>
      )}
      <Button
        variant="ghost"
        className="text-destructive w-full"
        onClick={() => handleOpenChange(true)}
        data-testid="billing-cancel-open"
      >
        {t("settings.cancel.action")}
      </Button>

      <Dialog open={isOpen} onOpenChange={handleOpenChange}>
        <DialogContent data-testid="billing-cancel-dialog">
          {step === "survey" && (
            <>
              <DialogHeader>
                <DialogTitle>{t("settings.cancel.title")}</DialogTitle>
                <DialogDescription>
                  {t("settings.cancel.description")}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-3">
                <span id={ids.reason} className="text-sm font-medium">
                  {t("settings.cancel.reasonLabel")}
                </span>
                <RadioGroup
                  aria-labelledby={ids.reason}
                  value={reason ?? ""}
                  onValueChange={(next) => {
                    if (isReason(next)) setReason(next);
                  }}
                  className="flex flex-col gap-2"
                >
                  {REASONS.map((value) => (
                    <Label
                      key={value}
                      className="has-data-checked:border-primary flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 font-normal"
                    >
                      <RadioGroupItem value={value} />
                      {t(`settings.cancel.reasons.${value}`)}
                    </Label>
                  ))}
                </RadioGroup>
                {reason === CancelReason.OTHER && (
                  <div className="flex flex-col gap-2">
                    <Label htmlFor={ids.details}>
                      {t("settings.cancel.detailsLabel")}
                    </Label>
                    <Textarea
                      id={ids.details}
                      value={details}
                      maxLength={CANCEL_DETAILS_MAX_LENGTH}
                      placeholder={t("settings.cancel.detailsPlaceholder")}
                      onChange={(event) => setDetails(event.target.value)}
                      required
                    />
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setIsOpen(false)}>
                  {t("settings.cancel.keep")}
                </Button>
                <Button
                  onClick={handleContinue}
                  disabled={!reason || isDetailsMissing}
                >
                  {t("settings.cancel.continue")}
                </Button>
              </DialogFooter>
            </>
          )}

          {step === "offer" && offer && (
            <>
              <DialogHeader>
                <DialogTitle>{t("settings.cancel.offerTitle")}</DialogTitle>
                <DialogDescription>
                  {t("settings.cancel.offerDescription", {
                    plan: planName,
                    amount: formatSar(offer.amount),
                    currency: offer.currency,
                    date,
                  })}
                </DialogDescription>
              </DialogHeader>
              {!offers.pause && (
                <p className="text-muted-foreground text-sm">
                  {t("settings.cancel.noPause")}
                </p>
              )}
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setStep("confirm")}
                  disabled={submit.isPending}
                >
                  {t("settings.cancel.cancelAnyway")}
                </Button>
                <Button
                  onClick={() => send("downgrade")}
                  disabled={submit.isPending}
                >
                  {submit.isPending ? (
                    <Spinner className="size-4" />
                  ) : (
                    t("settings.cancel.acceptDowngrade", { plan: planName })
                  )}
                </Button>
              </DialogFooter>
            </>
          )}

          {step === "confirm" && (
            <>
              <DialogHeader>
                <DialogTitle>{t("settings.cancel.title")}</DialogTitle>
                <DialogDescription>
                  {t("settings.cancel.confirmDescription", { date })}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={() => setIsOpen(false)}
                  disabled={submit.isPending}
                >
                  {t("settings.cancel.keep")}
                </Button>
                <Button
                  variant="destructive"
                  onClick={() => send()}
                  disabled={submit.isPending}
                >
                  {submit.isPending ? (
                    <Spinner className="size-4" />
                  ) : (
                    t("settings.cancel.confirm")
                  )}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};
