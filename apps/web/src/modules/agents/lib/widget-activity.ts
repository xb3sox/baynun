import * as z from "zod";

const activitySchema = z.object({
  lastConversationAt: z.iso.datetime().nullable(),
  /** Where the widget last loaded from (allowlisted origins only). */
  embed: z
    .object({ origin: z.url(), lastSeenAt: z.iso.datetime() })
    .nullable()
    .optional(),
});

export type WidgetActivity = z.infer<typeof activitySchema>;

/** "https://shop.example.com:8443" -> "shop.example.com:8443". */
export function embedDomain(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export function widgetActivityQuery(orgId: string, agentId: string) {
  return {
    queryKey: ["widget-activity", orgId, agentId],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const response = await fetch(
        `/api/organizations/${orgId}/agents/${agentId}/widget-activity`,
        { credentials: "include" },
      );
      if (!response.ok)
        throw new Error(`Failed to load status (${response.status})`);
      return activitySchema.parse(await response.json());
    },
  };
}
