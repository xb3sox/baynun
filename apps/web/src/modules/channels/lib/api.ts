import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { unwrap } from "~/modules/common/records/errors";

import type { CampaignBody, MessagingLimit } from "./campaigns";
import type { EmailReplyMode } from "./email";
import type { HelpdeskConnectBody } from "./helpdesk";
import type { MailboxProvider } from "./mailboxes";
import type { CreateConnectionBody } from "./state";
import type { WhatsAppEvent } from "@workspace/shared/constants";
import type { InferResponseType } from "hono/client";

const KEY = "channels";

const whatsapp = () => api.organizations[":id"].whatsapp.connections;

type ConnectionsRoute =
  (typeof api.organizations)[":id"]["whatsapp"]["connections"];

export type ConnectionList = InferResponseType<ConnectionsRoute["$get"], 200>;
export type Connection = ConnectionList["connections"][number];

type StuckSendsRoute =
  (typeof api.organizations)[":id"]["whatsapp"]["stuck-sends"];
export type StuckSend = InferResponseType<
  StuckSendsRoute["$get"],
  200
>["sends"][number];

type EventSendsRoute =
  (typeof api.organizations)[":id"]["whatsapp"]["event-sends"];
export type EventSend = InferResponseType<
  EventSendsRoute["$get"],
  200
>["sends"][number];

type EventTemplatesRoute = ReturnType<
  typeof whatsapp
>[":connectionId"]["event-templates"];
export type EventTemplate = InferResponseType<
  EventTemplatesRoute["$get"],
  200
>["eventTemplates"][number];

const campaigns = () => api.organizations[":id"].whatsapp.campaigns;

type CampaignsRoute =
  (typeof api.organizations)[":id"]["whatsapp"]["campaigns"];
export type Campaign = InferResponseType<
  CampaignsRoute["$get"],
  200
>["campaigns"][number];

const emailInboxes = () => api.organizations[":id"].channels.email.inboxes;

type EmailInboxesRoute =
  (typeof api.organizations)[":id"]["channels"]["email"]["inboxes"];
export type EmailInbox = InferResponseType<
  EmailInboxesRoute["$get"],
  200
>["inboxes"][number];

// Gmail / Outlook mailboxes (#523). The routes answer 404 while the
// feature flag is off: the list query then resolves to null.
const mailboxes = () => api.organizations[":id"].channels.email.mailboxes;

type MailboxesRoute =
  (typeof api.organizations)[":id"]["channels"]["email"]["mailboxes"];
export type MailboxList = InferResponseType<MailboxesRoute["$get"], 200>;
export type Mailbox = MailboxList["mailboxes"][number];

const telegramBots = () => api.organizations[":id"].channels.telegram.bots;

type TelegramBotsRoute =
  (typeof api.organizations)[":id"]["channels"]["telegram"]["bots"];
export type TelegramBot = InferResponseType<
  TelegramBotsRoute["$get"],
  200
>["bots"][number];

const voiceNumbers = () => api.organizations[":id"].channels.voice.numbers;

type VoiceNumbersRoute =
  (typeof api.organizations)[":id"]["channels"]["voice"]["numbers"];
export type VoiceNumber = InferResponseType<
  VoiceNumbersRoute["$get"],
  200
>["numbers"][number];

const metaChannel = () => api.organizations[":id"].channels.meta;

type MetaPagesRoute =
  (typeof api.organizations)[":id"]["channels"]["meta"]["pages"];
export type MetaPage = InferResponseType<
  MetaPagesRoute["$get"],
  200
>["pages"][number];

type MetaSelectionRoute =
  (typeof api.organizations)[":id"]["channels"]["meta"]["selections"][":selectionId"];
export type MetaSelection = InferResponseType<
  MetaSelectionRoute["$get"],
  200
>["selection"];
export type MetaConnectOutcome = InferResponseType<
  MetaSelectionRoute["$post"],
  200
>["outcome"];

const chatwootBots = () => api.organizations[":id"].channels.chatwoot.bots;

type ChatwootBotsRoute =
  (typeof api.organizations)[":id"]["channels"]["chatwoot"]["bots"];
export type ChatwootBot = InferResponseType<
  ChatwootBotsRoute["$get"],
  200
>["bots"][number];

export interface ChatwootBotBody {
  agentId: string;
  baseUrl: string;
  chatwootAccountId: string;
  accessToken: string;
  webhookSecret?: string;
}

export interface ChatwootBotPatch {
  agentId?: string;
  status?: "connected" | "disabled";
  accessToken?: string;
  /** `null` removes the saved secret (Chatwoot before 4.13 does not sign). */
  webhookSecret?: string | null;
  /** The response then carries the new webhook token, once. */
  regenerateWebhookToken?: true;
}

const helpdesk = () => api.organizations[":id"].channels.helpdesk;

type HelpdeskRoute = (typeof api.organizations)[":id"]["channels"]["helpdesk"];
export type HelpdeskConnection = NonNullable<
  InferResponseType<HelpdeskRoute["$get"], 200>["connection"]
>;

export interface EmailInboxPatch {
  agentId?: string;
  replyMode?: EmailReplyMode;
  status?: "connected" | "disabled";
}

export interface ConnectionPatch {
  agentId?: string;
  sandbox?: boolean;
  status?: "pending" | "disabled";
  accessToken?: string;
  appSecret?: string;
  regenerateVerifyToken?: true;
  messagingLimit?: MessagingLimit | null;
}

const queries = {
  connections: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "connections"],
      queryFn: () => unwrap(whatsapp().$get({ param: { id: organizationId } })),
    }),
  emailInboxes: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "email-inboxes"],
      queryFn: () =>
        unwrap(emailInboxes().$get({ param: { id: organizationId } })),
    }),
  mailboxes: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "mailboxes"],
      queryFn: async (): Promise<MailboxList | null> => {
        const request = mailboxes().$get({ param: { id: organizationId } });
        const res = await request;
        if (res.status === 404) return null;
        return unwrap(Promise.resolve(res));
      },
    }),
  telegramBots: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "telegram-bots"],
      queryFn: () =>
        unwrap(telegramBots().$get({ param: { id: organizationId } })),
    }),
  voiceNumbers: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "voice-numbers"],
      queryFn: () =>
        unwrap(voiceNumbers().$get({ param: { id: organizationId } })),
    }),
  metaPages: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "meta-pages"],
      queryFn: () =>
        unwrap(metaChannel().pages.$get({ param: { id: organizationId } })),
    }),
  // The Pages a Facebook sign-in returned, for the admin to tick.
  metaSelection: (organizationId: string, selectionId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "meta-selection", selectionId],
      queryFn: () =>
        unwrap(
          metaChannel().selections[":selectionId"].$get({
            param: { id: organizationId, selectionId },
          }),
        ),
      retry: false,
      staleTime: Infinity,
    }),
  chatwootBots: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "chatwoot-bots"],
      queryFn: () =>
        unwrap(chatwootBots().$get({ param: { id: organizationId } })),
    }),
  eventTemplates: (organizationId: string, connectionId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "event-templates", connectionId],
      queryFn: () =>
        unwrap(
          whatsapp()[":connectionId"]["event-templates"].$get({
            param: { id: organizationId, connectionId },
          }),
        ),
    }),
  eventSends: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "event-sends"],
      // New orders and bookings keep arriving; paused when hidden.
      refetchInterval: 60_000,
      queryFn: () =>
        unwrap(
          api.organizations[":id"].whatsapp["event-sends"].$get({
            param: { id: organizationId },
          }),
        ),
    }),
  campaigns: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "campaigns"],
      // Delivery, read and reply counts move while a campaign runs.
      refetchInterval: 30_000,
      queryFn: () =>
        unwrap(campaigns().$get({ param: { id: organizationId } })),
    }),
  helpdesk: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "helpdesk"],
      queryFn: () => unwrap(helpdesk().$get({ param: { id: organizationId } })),
    }),
  stuckSends: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "stuck-sends"],
      // Keeps an open panel current (new failures, sweeps); paused when hidden.
      refetchInterval: 60_000,
      queryFn: () =>
        unwrap(
          api.organizations[":id"].whatsapp["stuck-sends"].$get({
            param: { id: organizationId },
          }),
        ),
    }),
};

/**
 * Secrets only ever travel in these mutation variables (and the one-time
 * verify token in a response). `gcTime: 0` drops the mutation, with its
 * variables and data, as soon as nothing observes it, on success or failure.
 */
const mutations = {
  create: mutationOptions({
    mutationKey: [KEY, "create"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: CreateConnectionBody;
    }) =>
      unwrap(
        whatsapp().$post({
          param: { id: organizationId },
          json: body,
        }),
      ),
  }),
  update: mutationOptions({
    mutationKey: [KEY, "update"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      connectionId,
      patch,
    }: {
      organizationId: string;
      connectionId: string;
      patch: ConnectionPatch;
    }) =>
      unwrap(
        whatsapp()[":connectionId"].$patch({
          param: { id: organizationId, connectionId },
          json: patch,
        }),
      ),
  }),
  // The inbound token travels once, in the response: never kept around.
  createEmailInbox: mutationOptions({
    mutationKey: [KEY, "create-email-inbox"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: { agentId: string; address: string; replyMode: EmailReplyMode };
    }) =>
      unwrap(
        emailInboxes().$post({ param: { id: organizationId }, json: body }),
      ),
  }),
  updateEmailInbox: mutationOptions({
    mutationKey: [KEY, "update-email-inbox"],
    mutationFn: ({
      organizationId,
      inboxId,
      patch,
    }: {
      organizationId: string;
      inboxId: string;
      patch: EmailInboxPatch;
    }) =>
      unwrap(
        emailInboxes()[":inboxId"].$patch({
          param: { id: organizationId, inboxId },
          json: patch,
        }),
      ),
  }),
  // The bot token travels once, in these variables: never kept around.
  connectTelegramBot: mutationOptions({
    mutationKey: [KEY, "connect-telegram-bot"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: { agentId: string; botToken: string };
    }) =>
      unwrap(
        telegramBots().$post({ param: { id: organizationId }, json: body }),
      ),
  }),
  disconnectTelegramBot: mutationOptions({
    mutationKey: [KEY, "disconnect-telegram-bot"],
    mutationFn: ({
      organizationId,
      channelId,
    }: {
      organizationId: string;
      channelId: string;
    }) =>
      unwrap(
        telegramBots()[":channelId"].$delete({
          param: { id: organizationId, channelId },
        }),
      ),
  }),
  connectVoiceNumber: mutationOptions({
    mutationKey: [KEY, "connect-voice-number"],
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: {
        agentId: string;
        phoneNumber: string;
        provider: "sip";
      };
    }) =>
      unwrap(
        voiceNumbers().$post({ param: { id: organizationId }, json: body }),
      ),
  }),
  // The code sent to a pending number proves the workspace owns it (#760).
  verifyVoiceNumber: mutationOptions({
    mutationKey: [KEY, "verify-voice-number"],
    mutationFn: ({
      organizationId,
      numberId,
      code,
    }: {
      organizationId: string;
      numberId: string;
      code: string;
    }) =>
      unwrap(
        voiceNumbers()[":numberId"].verify.$post({
          param: { id: organizationId, numberId },
          json: { code },
        }),
      ),
  }),
  setVoiceRecording: mutationOptions({
    mutationKey: [KEY, "set-voice-recording"],
    mutationFn: ({
      organizationId,
      numberId,
      recordCalls,
    }: {
      organizationId: string;
      numberId: string;
      recordCalls: boolean;
    }) =>
      unwrap(
        voiceNumbers()[":numberId"].$patch({
          param: { id: organizationId, numberId },
          json: { recordCalls },
        }),
      ),
  }),
  disconnectVoiceNumber: mutationOptions({
    mutationKey: [KEY, "disconnect-voice-number"],
    mutationFn: ({
      organizationId,
      numberId,
    }: {
      organizationId: string;
      numberId: string;
    }) =>
      unwrap(
        voiceNumbers()[":numberId"].$delete({
          param: { id: organizationId, numberId },
        }),
      ),
  }),
  // Gmail / Outlook (#523): the answer is the provider's consent URL.
  startMailboxOAuth: mutationOptions({
    mutationKey: [KEY, "start-mailbox-oauth"],
    mutationFn: ({
      organizationId,
      provider,
      agentId,
    }: {
      organizationId: string;
      provider: MailboxProvider;
      agentId: string;
    }) =>
      unwrap(
        mailboxes().oauth.start.$post({
          param: { id: organizationId },
          json: { provider, agentId },
        }),
      ),
  }),
  disconnectMailbox: mutationOptions({
    mutationKey: [KEY, "disconnect-mailbox"],
    mutationFn: async ({
      organizationId,
      mailboxId,
    }: {
      organizationId: string;
      mailboxId: string;
    }) => {
      const res = await mailboxes()[":mailboxId"].$delete({
        param: { id: organizationId, mailboxId },
      });
      if (!res.ok) await unwrap(Promise.resolve(res));
    },
  }),
  // Messenger and Instagram (issue #107): the answer is Meta's sign-in URL.
  startMetaOAuth: mutationOptions({
    mutationKey: [KEY, "start-meta-oauth"],
    mutationFn: ({
      organizationId,
      agentId,
    }: {
      organizationId: string;
      agentId: string;
    }) =>
      unwrap(
        metaChannel().oauth.start.$post({
          param: { id: organizationId },
          json: { agentId },
        }),
      ),
  }),
  // Connects only the ticked Pages; the selection is used once.
  confirmMetaSelection: mutationOptions({
    mutationKey: [KEY, "confirm-meta-selection"],
    mutationFn: ({
      organizationId,
      selectionId,
      pageIds,
    }: {
      organizationId: string;
      selectionId: string;
      pageIds: string[];
    }) =>
      unwrap(
        metaChannel().selections[":selectionId"].$post({
          param: { id: organizationId, selectionId },
          json: { pageIds },
        }),
      ),
  }),
  discardMetaSelection: mutationOptions({
    mutationKey: [KEY, "discard-meta-selection"],
    mutationFn: ({
      organizationId,
      selectionId,
    }: {
      organizationId: string;
      selectionId: string;
    }) =>
      unwrap(
        metaChannel().selections[":selectionId"].$delete({
          param: { id: organizationId, selectionId },
        }),
      ),
  }),
  disconnectMetaPage: mutationOptions({
    mutationKey: [KEY, "disconnect-meta-page"],
    mutationFn: ({
      organizationId,
      channelId,
    }: {
      organizationId: string;
      channelId: string;
    }) =>
      unwrap(
        metaChannel().pages[":channelId"].$delete({
          param: { id: organizationId, channelId },
        }),
      ),
  }),
  createMetaTestPage: mutationOptions({
    mutationKey: [KEY, "create-meta-test-page"],
    mutationFn: ({
      organizationId,
      agentId,
    }: {
      organizationId: string;
      agentId: string;
    }) =>
      unwrap(
        metaChannel().simulator.pages.$post({
          param: { id: organizationId },
          json: { agentId },
        }),
      ),
  }),
  simulateMeta: mutationOptions({
    mutationKey: [KEY, "simulate-meta"],
    mutationFn: ({
      organizationId,
      channelId,
      platform,
      text,
    }: {
      organizationId: string;
      channelId: string;
      platform: "messenger" | "instagram";
      text: string;
    }) =>
      unwrap(
        metaChannel().simulate.$post({
          param: { id: organizationId },
          json: { channelId, platform, text: text.trim() },
        }),
      ),
  }),
  // The bot token and secret go up once; the webhook token comes back once.
  createChatwootBot: mutationOptions({
    mutationKey: [KEY, "create-chatwoot-bot"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: ChatwootBotBody;
    }) =>
      unwrap(
        chatwootBots().$post({ param: { id: organizationId }, json: body }),
      ),
  }),
  updateChatwootBot: mutationOptions({
    mutationKey: [KEY, "update-chatwoot-bot"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      botId,
      patch,
    }: {
      organizationId: string;
      botId: string;
      patch: ChatwootBotPatch;
    }) =>
      unwrap(
        chatwootBots()[":botId"].$patch({
          param: { id: organizationId, botId },
          json: patch,
        }),
      ),
  }),
  saveEventTemplate: mutationOptions({
    mutationKey: [KEY, "save-event-template"],
    mutationFn: ({
      organizationId,
      connectionId,
      event,
      body,
    }: {
      organizationId: string;
      connectionId: string;
      event: WhatsAppEvent;
      body: { templateId: string; variables: string[]; enabled: boolean };
    }) =>
      unwrap(
        whatsapp()[":connectionId"]["event-templates"][":event"].$put({
          param: { id: organizationId, connectionId, event },
          json: body,
        }),
      ),
  }),
  removeEventTemplate: mutationOptions({
    mutationKey: [KEY, "remove-event-template"],
    mutationFn: ({
      organizationId,
      connectionId,
      event,
    }: {
      organizationId: string;
      connectionId: string;
      event: WhatsAppEvent;
    }) =>
      unwrap(
        whatsapp()[":connectionId"]["event-templates"][":event"].$delete({
          param: { id: organizationId, connectionId, event },
        }),
      ),
  }),
  createCampaign: mutationOptions({
    mutationKey: [KEY, "create-campaign"],
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: CampaignBody;
    }) =>
      unwrap(campaigns().$post({ param: { id: organizationId }, json: body })),
  }),
  cancelCampaign: mutationOptions({
    mutationKey: [KEY, "cancel-campaign"],
    mutationFn: ({
      organizationId,
      campaignId,
    }: {
      organizationId: string;
      campaignId: string;
    }) =>
      unwrap(
        campaigns()[":campaignId"].cancel.$post({
          param: { id: organizationId, campaignId },
        }),
      ),
  }),
  connectHelpdesk: mutationOptions({
    mutationKey: [KEY, "connect-helpdesk"],
    gcTime: 0,
    mutationFn: ({
      organizationId,
      body,
    }: {
      organizationId: string;
      body: HelpdeskConnectBody;
    }) =>
      unwrap(helpdesk().$put({ param: { id: organizationId }, json: body })),
  }),
  setHelpdeskEnabled: mutationOptions({
    mutationKey: [KEY, "set-helpdesk-enabled"],
    mutationFn: ({
      organizationId,
      enabled,
    }: {
      organizationId: string;
      enabled: boolean;
    }) =>
      unwrap(
        helpdesk().$patch({ param: { id: organizationId }, json: { enabled } }),
      ),
  }),
  disconnectHelpdesk: mutationOptions({
    mutationKey: [KEY, "disconnect-helpdesk"],
    mutationFn: ({ organizationId }: { organizationId: string }) =>
      unwrap(helpdesk().$delete({ param: { id: organizationId } })),
  }),
  simulate: mutationOptions({
    mutationKey: [KEY, "simulate"],
    mutationFn: ({
      organizationId,
      connectionId,
      from,
      text,
    }: {
      organizationId: string;
      connectionId: string;
      from: string;
      text: string;
    }) =>
      unwrap(
        api.organizations[":id"].whatsapp.simulate.$post({
          param: { id: organizationId },
          json: { connectionId, from: from.trim(), text: text.trim() },
        }),
      ),
  }),
};

export const channels = {
  queries,
  mutations,
  key: (organizationId: string) => [KEY, organizationId],
};
