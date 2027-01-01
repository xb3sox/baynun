"use client";

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import {
  RecordActions,
  RecordCell,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import { formatSar } from "~/modules/billing/invoices/format";
import { billing } from "~/modules/billing/lib/api";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";
import { formatCount } from "~/modules/overview/lib/format";

import type { BillingConfigTopUpPack } from "@workspace/billing";

/**
 * Top-up packs (#412) from the billing config, for owners and admins (the
 * page checks billing `create`, as the checkout API does). Buy opens the
 * hosted Moyasar invoice; the credits are added once its payment is
 * confirmed, then show in Usage here and on Home. Configured prices are
 * charged as is, so they include VAT.
 */
export const TopUpPacks = ({
  packs,
  referenceId,
}: {
  packs: readonly BillingConfigTopUpPack[];
  referenceId: string;
}) => {
  const { t, i18n } = useTranslation("billing");
  const router = useRouter();

  const checkout = useMutation({
    ...billing.mutations.checkout.create,
    onSuccess: ({ url }) => {
      if (!url) {
        toast.add({ title: t("error.checkout"), type: "error" });
        return;
      }
      router.push(url);
    },
    onError: () => toast.add({ title: t("error.checkout"), type: "error" }),
  });

  const handleBuy = (variantId: string) => {
    const back = window.location.href;
    checkout.mutate({
      json: {
        variant: { id: variantId },
        referenceId,
        redirect: { success: back, cancel: back },
      },
    });
  };

  return (
    <SettingsCard data-testid="billing-topups">
      <SettingsCardHeader>
        <SettingsCardTitle>{t("settings.topUp.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("settings.topUp.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        <RecordList
          columns="minmax(0,1fr) minmax(0,1fr) auto"
          // The section's own line closes it.
          className="max-md:border-b-0"
        >
          {packs.map((pack) => {
            const credits = formatCount(pack.credits, i18n.language);
            const isBuying =
              checkout.isPending &&
              checkout.variables.json.variant.id === pack.id;
            return (
              <RecordRow key={pack.id} data-testid="billing-topup-pack">
                <span className="min-w-0 font-medium">
                  {t("settings.topUp.credits", { credits })}
                </span>
                <RecordCell phone="below" className="tabular-nums">
                  {t("settings.topUp.price", {
                    amount: formatSar(pack.cost),
                  })}
                </RecordCell>
                <RecordActions className="max-md:row-span-2 max-md:me-0">
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={t("settings.topUp.buyLabel", { credits })}
                    disabled={checkout.isPending}
                    onClick={() => handleBuy(pack.id)}
                  >
                    {isBuying && <Spinner className="size-4" />}
                    {t("settings.topUp.buy")}
                  </Button>
                </RecordActions>
              </RecordRow>
            );
          })}
        </RecordList>
      </SettingsCardContent>
    </SettingsCard>
  );
};
