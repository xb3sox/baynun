import { createTransport } from "nodemailer";

import { assertSafeEmailHeaders } from "../../utils/headers";
import { env } from "./env";

import type { EmailProviderStrategy } from "../types";

const from = env.EMAIL_FROM;

export const strategy = {
  send: async ({
    to,
    subject,
    html,
    text,
    messageId,
    inReplyTo,
    references,
    replyTo,
    headers,
  }) => {
    assertSafeEmailHeaders(headers);
    const transporter = createTransport({
      host: env.NODEMAILER_HOST,
      port: env.NODEMAILER_PORT,
      auth: {
        user: env.NODEMAILER_USER,
        pass: env.NODEMAILER_PASSWORD,
      },
      // A stalled server fails the send instead of hanging it (minutes by
      // default): queued sends, e.g. the appointment notice outbox (2-minute
      // lease), rely on a send ending well within its lease.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });

    await transporter.sendMail({
      from,
      to,
      subject,
      html,
      text,
      messageId,
      inReplyTo,
      references,
      replyTo,
      headers,
    });
  },
} satisfies EmailProviderStrategy;
