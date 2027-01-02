"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { SettingRow } from "@workspace/ui-web/setting-row";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { toast } from "@workspace/ui-web/toast";

import { authClient } from "~/lib/auth/client";
import { auth } from "~/modules/auth/lib/api";
import {
  SettingsCard,
  SettingsCardContent,
  SettingsCardDescription,
  SettingsCardHeader,
  SettingsCardTitle,
} from "~/modules/common/layout/dashboard/settings-card";

import { RequirePassword } from "../require-password";
import { BackupCodesDialog } from "./backup-codes";
import { TotpDialog } from "./totp";

import type { PasswordPayload } from "@workspace/auth";

/** One dialog at a time. The first four ask for the password. */
type Step =
  | "turnOn"
  | "turnOff"
  | "anotherPhone"
  | "newCodes"
  | "totp"
  | "codes";

/** Scan, code, recovery codes. Another phone has no new codes to save. */
const SET_UP_STEPS = 3;

// Each dialog shows its own problem, so none of these needs a toast.
const quiet = { onError: () => undefined };

/**
 * A code from the phone on top of the password. Turning it on goes password,
 * scan, code, recovery codes; it is on once the first code is right.
 */
export const TwoFactorAuthentication = () => {
  const { t } = useTranslation(["common", "auth"]);
  const { data: session } = authClient.useSession();
  const userId = session?.user.id;
  const isOn = session?.user.twoFactorEnabled ?? false;
  const accounts = useQuery({
    ...auth.queries.accounts.getAll(userId),
    enabled: !!userId,
  });
  // Every step below asks for the password, so there has to be one.
  const needsPassword =
    !isOn &&
    !!accounts.data &&
    !accounts.data.some(({ providerId }) => providerId === "credential");

  const [step, setStep] = useState<Step | null>(null);
  const [uri, setUri] = useState("");
  const [codes, setCodes] = useState<readonly string[]>([]);

  const enable = useMutation({ ...auth.mutations.twoFactor.enable, ...quiet });
  const disable = useMutation({
    ...auth.mutations.twoFactor.disable,
    ...quiet,
  });
  const getUri = useMutation({
    ...auth.mutations.twoFactor.totp.getUri,
    ...quiet,
  });
  const renew = useMutation({
    ...auth.mutations.twoFactor.backupCodes.generate,
    ...quiet,
  });

  const handleTurnOn = async (data: PasswordPayload) => {
    const response = await enable.mutateAsync(data);
    if (response.method !== "totp") return;
    setUri(response.totpURI);
    setCodes(response.backupCodes);
    setStep("totp");
  };
  const handleTurnOff = async (data: PasswordPayload) => {
    await disable.mutateAsync(data);
    setStep(null);
    toast.add({
      title: t("account.twoFactor.disable.success"),
      type: "success",
    });
  };
  const handleAnotherPhone = async (data: PasswordPayload) => {
    const { totpURI } = await getUri.mutateAsync(data);
    setUri(totpURI);
    // The recovery codes they saved keep working.
    setCodes([]);
    setStep("totp");
  };
  const handleNewCodes = async (data: PasswordPayload) => {
    const { backupCodes } = await renew.mutateAsync(data);
    setCodes(backupCodes);
    setStep("codes");
  };
  const handleVerified = () => {
    if (codes.length > 0) {
      setStep("codes");
      return;
    }
    setStep(null);
    toast.add({
      title: t("account.twoFactor.totp.success"),
      type: "success",
    });
  };
  // Said once the codes are put away: on a phone it would sit on top of them.
  const handleCodesClosed = () => {
    setStep(null);
    if (!enable.isSuccess) return;
    enable.reset();
    toast.add({
      title: t("account.twoFactor.enable.success"),
      type: "success",
    });
  };

  const dialog = (id: Step) => ({
    open: step === id,
    onOpenChange: (open: boolean) => {
      if (!open) setStep((current) => (current === id ? null : current));
    },
  });

  return (
    <SettingsCard>
      <SettingsCardHeader>
        <SettingsCardTitle>{t("account.twoFactor.title")}</SettingsCardTitle>
        <SettingsCardDescription>
          {t("account.twoFactor.description")}
        </SettingsCardDescription>
      </SettingsCardHeader>

      <SettingsCardContent>
        <SettingRow
          data-testid="two-factor"
          data-state={isOn ? "on" : "off"}
          label={
            <StatusDot tone={isOn ? "success" : "neutral"}>
              {isOn ? t("account.twoFactor.on") : t("account.twoFactor.off")}
            </StatusDot>
          }
          description={
            needsPassword ? t("account.twoFactor.needsPassword") : undefined
          }
        >
          <Button
            type="button"
            variant="outline"
            disabled={
              !session || needsPassword || (!isOn && accounts.isPending)
            }
            onClick={() => setStep(isOn ? "turnOff" : "turnOn")}
          >
            {isOn
              ? t("account.twoFactor.turnOff")
              : t("account.twoFactor.turnOn")}
          </Button>
        </SettingRow>
        {isOn ? (
          <>
            <SettingRow
              label={t("account.twoFactor.totp.title")}
              description={t("account.twoFactor.totp.description")}
            >
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep("anotherPhone")}
              >
                {t("account.twoFactor.totp.again")}
              </Button>
            </SettingRow>
            <SettingRow
              label={t("account.twoFactor.backupCodes.title")}
              description={t("account.twoFactor.backupCodes.description")}
            >
              <Button
                type="button"
                variant="outline"
                onClick={() => setStep("newCodes")}
              >
                {t("account.twoFactor.backupCodes.renew.cta")}
              </Button>
            </SettingRow>
          </>
        ) : null}
      </SettingsCardContent>

      <RequirePassword
        {...dialog("turnOn")}
        title={t("account.twoFactor.enable.title")}
        description={t("account.twoFactor.enable.description")}
        onConfirm={handleTurnOn}
      />
      <RequirePassword
        {...dialog("turnOff")}
        title={t("account.twoFactor.disable.title")}
        description={t("account.twoFactor.disable.description")}
        cta={t("account.twoFactor.turnOff")}
        isDestructive
        onConfirm={handleTurnOff}
      />
      <RequirePassword
        {...dialog("anotherPhone")}
        onConfirm={handleAnotherPhone}
      />
      <RequirePassword
        {...dialog("newCodes")}
        title={t("account.twoFactor.backupCodes.renew.title")}
        description={t("account.twoFactor.backupCodes.renew.description")}
        cta={t("account.twoFactor.backupCodes.renew.cta")}
        onConfirm={handleNewCodes}
      />
      <TotpDialog
        {...dialog("totp")}
        uri={uri}
        total={codes.length > 0 ? SET_UP_STEPS : SET_UP_STEPS - 1}
        onVerified={handleVerified}
      />
      <BackupCodesDialog
        open={step === "codes"}
        onOpenChange={(open) => {
          if (!open) handleCodesClosed();
        }}
        codes={codes}
        step={
          enable.isSuccess
            ? t("account.twoFactor.totp.step", {
                step: SET_UP_STEPS,
                total: SET_UP_STEPS,
              })
            : undefined
        }
      />
    </SettingsCard>
  );
};
