import { logger } from "@workspace/shared/logger";

import { strategy } from "./providers";
import { env as providerEnv } from "./providers/nodemailer/env";
import { getTemplate } from "./templates";

import type { EmailThreadingHeaders } from "./providers/types";
import type { EmailTemplate, EmailVariables } from "./types";
import type { EmailHeaders } from "./utils/headers";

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

    const result = await strategy.send({ to, subject, html, text, headers });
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
  return strategy.send({ to, subject, html, text, headers, ...threading });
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
