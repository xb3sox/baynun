import * as React from "react";

import { getTranslation } from "@workspace/i18n/server";

import { personal } from "../../utils/personal";
import { LifecycleEmail } from "../_components/lifecycle-email";

import type {
  CommonEmailProps,
  EmailTemplate,
  EmailVariables,
} from "../../types";

type Props = EmailVariables[typeof EmailTemplate.HANDOFF_WAITING] &
  CommonEmailProps;

export const HandoffWaiting = async ({
  url,
  agent,
  workspace,
  locale,
}: Props) => {
  const { t, i18n } = await getTranslation({ locale, ns: "common" });

  return (
    <LifecycleEmail
      locale={i18n.language}
      url={url}
      preview={t("lifecycleEmail.handoffWaiting.preview")}
      heading={t("lifecycleEmail.handoffWaiting.heading")}
      body={t("lifecycleEmail.handoffWaiting.body", {
        agent: personal(agent),
      })}
      facts={
        workspace
          ? [{ label: t("workspace"), value: personal(workspace) }]
          : undefined
      }
      cta={t("lifecycleEmail.handoffWaiting.cta")}
    />
  );
};

HandoffWaiting.subject = async ({ locale }: CommonEmailProps) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  return t("lifecycleEmail.handoffWaiting.subject");
};

HandoffWaiting.PreviewProps = {
  url: "http://localhost:3000/dashboard/inbox",
  agent: "متجر الريف",
  workspace: "عطور نور",
  locale: "ar",
};

export default HandoffWaiting;
