"use client";

import { useSyncExternalStore } from "react";

import { useTranslation } from "@workspace/i18n";

import { readRefusedEmail } from "./lib/refused-email";

const noSubscription = () => () => undefined;

/** Names the address where this tab knows it, so a typing mistake shows. */
export const RefusedTitle = () => {
  const { t } = useTranslation("auth");
  const email = useSyncExternalStore(
    noSubscription,
    readRefusedEmail,
    () => "",
  );
  if (!email) return t("register.inviteOnly.refusedTitle");

  return (
    <>
      {t("register.inviteOnly.refusedFor")}{" "}
      <bdi dir="ltr" className="wrap-anywhere">
        {email}
      </bdi>
    </>
  );
};
