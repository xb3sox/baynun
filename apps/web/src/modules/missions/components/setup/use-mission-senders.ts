"use client";

import { useQuery } from "@tanstack/react-query";

import { channels } from "~/modules/channels/lib/api";

import type { MissionChannel } from "../../lib/missions";

export interface Choice {
  readonly value: string;
  readonly label: string;
  /** What tells it from the others, under its name in the list. */
  readonly text?: string;
}

/** A list to choose from, as its field needs it. */
export interface Choices {
  readonly items: readonly Choice[];
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly refetch: () => unknown;
}

/** Only what a field shows of a query, so nothing else draws it again. */
export const stateOf = ({
  isPending,
  isError,
  refetch,
}: Omit<Choices, "items">) => ({ isPending, isError, refetch });

/** What was missing may be connected in another tab: look again on the way back. */
export const FRESH_ON_RETURN = { refetchOnWindowFocus: "always" } as const;

/** Where a mission can be sent from: numbers, bots or Pages that are on. */
export function useMissionSenders(
  organizationId: string,
  channel: MissionChannel,
  /** Also the ones that are off, to name the one of an older mission. */
  { withDisabled = false }: { withDisabled?: boolean } = {},
): Choices {
  const isOffered = ({ status }: { status: string }) =>
    withDisabled || status !== "disabled";
  const numbers = useQuery({
    ...channels.queries.connections(organizationId),
    ...FRESH_ON_RETURN,
    enabled: channel === "whatsapp",
  });
  const bots = useQuery({
    ...channels.queries.telegramBots(organizationId),
    ...FRESH_ON_RETURN,
    enabled: channel === "telegram",
  });
  const pages = useQuery({
    ...channels.queries.metaPages(organizationId),
    ...FRESH_ON_RETURN,
    enabled: channel === "messenger" || channel === "instagram",
  });

  if (channel === "whatsapp") {
    return {
      ...stateOf(numbers),
      items: (numbers.data?.connections ?? [])
        .filter(isOffered)
        .map((number) => ({
          value: number.id,
          label: number.displayPhoneNumber ?? number.phoneNumberId,
        })),
    };
  }
  if (channel === "telegram") {
    return {
      ...stateOf(bots),
      items: (bots.data?.bots ?? []).filter(isOffered).map((bot) => ({
        value: bot.id,
        label: bot.botUsername ? `@${bot.botUsername}` : bot.botId,
      })),
    };
  }
  return {
    ...stateOf(pages),
    items: (pages.data?.pages ?? [])
      .filter(
        (page) =>
          isOffered(page) &&
          (channel !== "instagram" || page.instagramAccountId),
      )
      .map((page) => ({
        value: page.id,
        label:
          channel === "instagram" && page.instagramUsername
            ? `@${page.instagramUsername}`
            : (page.pageName ?? page.pageId),
      })),
  };
}
