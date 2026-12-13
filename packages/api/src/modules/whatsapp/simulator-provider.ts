/**
 * In-process WhatsApp provider for development, tests and sandbox
 * connections: records what would have been sent and returns a fake
 * provider message id. It can be told to fail the next sends. Never selected
 * in production (see `selectWhatsAppProvider`).
 */
import { generateId } from "@workspace/shared/utils";

import type {
  WhatsAppChoice,
  WhatsAppProvider,
  WhatsAppSendFailure,
  WhatsAppSendResult,
  WhatsAppTemplateSend,
  WhatsAppTextSend,
} from "./provider";

/** A recorded send; the access token is deliberately not kept. */
export interface SimulatedWhatsAppSend {
  phoneNumberId: string;
  to: string;
  /** The text, or the template's name for a template send. */
  text: string;
  template?: { name: string; languageCode: string; parameters: string[] };
  /** The interactive message's choices (issues #494, #510). */
  buttons?: WhatsAppChoice[];
  /** Sent as a list message (an AI list or cards, issue #510). */
  asList?: true;
  callbackData: string;
  providerMessageId: string;
  at: Date;
}

export interface WhatsAppSimulator extends WhatsAppProvider {
  readonly sent: SimulatedWhatsAppSend[];
  /** The next `times` sends return `failure` instead of succeeding. */
  failNext(failure: Omit<WhatsAppSendFailure, "ok">, times?: number): void;
  reset(): void;
}

const MAX_RECORDED_SENDS = 1000;

export function createSimulatorProvider(): WhatsAppSimulator {
  const sent: SimulatedWhatsAppSend[] = [];
  const failures: WhatsAppSendFailure[] = [];

  const record = (
    input: Omit<WhatsAppTextSend, "text" | "accessToken">,
    text: string,
    template?: SimulatedWhatsAppSend["template"],
  ): Promise<WhatsAppSendResult> => {
    const buttons = input.buttons?.length
      ? input.buttons.map(({ id, label, description }) => ({
          id,
          label,
          ...(description ? { description } : {}),
        }))
      : undefined;
    const failure = failures.shift();
    if (failure) return Promise.resolve(failure);
    const providerMessageId = `wamid.sim.${generateId()}`;
    sent.push({
      phoneNumberId: input.phoneNumberId,
      to: input.to,
      text,
      ...(template ? { template } : {}),
      ...(buttons ? { buttons } : {}),
      ...(buttons && input.asList ? { asList: true as const } : {}),
      callbackData: input.callbackData,
      providerMessageId,
      at: new Date(),
    });
    if (sent.length > MAX_RECORDED_SENDS) sent.shift();
    return Promise.resolve({ ok: true, providerMessageId });
  };

  return {
    name: "simulator",
    sent,
    failNext(failure, times = 1) {
      for (let i = 0; i < times; i += 1)
        failures.push({ ok: false, ...failure });
    },
    reset() {
      sent.length = 0;
      failures.length = 0;
    },
    sendText(input: WhatsAppTextSend): Promise<WhatsAppSendResult> {
      return record(input, input.text);
    },
    sendTemplate(input: WhatsAppTemplateSend): Promise<WhatsAppSendResult> {
      return record(input, input.name, {
        name: input.name,
        languageCode: input.languageCode,
        parameters: [...input.parameters],
      });
    },
  };
}

/** Shared instance used for sandbox connections. */
export const whatsappSimulator = createSimulatorProvider();
