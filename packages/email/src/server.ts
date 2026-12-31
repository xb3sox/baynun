import { reportOutage } from "@workspace/monitoring-web/server";
import { logger } from "@workspace/shared/logger";

import { strategy } from "./providers";
import { env as providerEnv } from "./providers/nodemailer/env";
import { getTemplate } from "./templates";

import type { EmailThreadingHeaders } from "./providers/types";
import type { EmailTemplate, EmailVariables } from "./types";
import type { EmailHeaders } from "./utils/headers";

/** Hands an email to the mail service; a failure is reported (#1071). */
const deliver: typeof strategy.send = async (email) => {
  try {
    await strategy.send(email);
  } catch (error) {
    await reportOutage("email", error, mailFailure(error));
    throw error;
  }
};

/** The mail client's code and SMTP status; its message holds addresses. */
const mailFailure = (error: unknown) => {
  if (!(error instanceof Error)) return {};
  const code = "code" in error ? error.code : undefined;
  const status = "responseCode" in error ? error.responseCode : undefined;
  return {
    ...(typeof code === "string" && /^E[A-Z]+$/.test(code) ? { code } : {}),
    ...(typeof status === "number" ? { statusCode: status } : {}),
  };
};

const sendEmail = async <T extends EmailTemplate>({
  to,
  template,
  locale,
  variables,
  headers,
}: {
  to: string;
  template: T;
  variables: EmailVariables[T];
  locale?: string;
  /** Extra headers, e.g. `listUnsubscribeHeaders` (issue #640). */
  headers?: EmailHeaders;
}) => {
  logger.info(`Sending email ${template} to ${to}`);

  try {
    const { html, text, subject } = await getTemplate({
      id: template,
      variables,
      locale,
    });

    const result = await deliver({ to, subject, html, text, headers });
    logger.info(`Email sent successfully to ${to}`);

    return result;
  } catch (error) {
    logger.error(error, `Failed to send email ${template} to ${to}`);
    throw error;
  }
};

const sendRawEmail = async ({
  to,
  subject,
  html,
  text,
  headers,
  ...threading
}: {
  to: string;
  subject: string;
  html?: string;
  text: string;
  headers?: EmailHeaders;
} & EmailThreadingHeaders) => {
  logger.info(`Sending raw email to ${to}`);
  return deliver({ to, subject, html, text, headers, ...threading });
};

/**
 * Whether outbound email can be attempted: a sender address and the active
 * provider's host are set. Features that email customers as a courtesy (not
 * auth mail) check this and skip email when it is false.
 */
const isEmailConfigured = (): boolean => {
  try {
    return Boolean(
      providerEnv.EMAIL_FROM?.trim() && providerEnv.NODEMAILER_HOST?.trim(),
    );
  } catch {
    return false;
  }
};

export { listUnsubscribeHeaders } from "./utils/headers";
export type { EmailHeaders } from "./utils/headers";
export { isEmailConfigured, sendEmail, sendRawEmail };
