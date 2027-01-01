import { queryOptions } from "@tanstack/react-query";
import * as z from "zod";

/**
 * Questions the agent could not answer (#90), shared by the unanswered
 * queue and the knowledge screen's missing-knowledge suggestion (#623), so
 * answering one in the queue updates both.
 */

const inquirySchema = z.object({
  id: z.string(),
  sampleQuestion: z.string(),
  occurrenceCount: z.number(),
  lastSeenAt: z.string(),
  /** Where it was asked last; gone once that conversation is erased. */
  lastConversationId: z.string().nullish(),
});

const inquiriesResponseSchema = z.object({
  inquiries: z.array(inquirySchema),
});

export type Inquiry = z.infer<typeof inquirySchema>;

export function inquiriesPath(orgId: string, agentId: string, suffix = "") {
  return `/api/organizations/${orgId}/agents/${agentId}/inquiries${suffix}`;
}

/** Open questions, most asked first. */
export const openInquiriesQuery = (orgId: string, agentId: string) =>
  queryOptions({
    queryKey: ["agent-inquiries", orgId, agentId, "open"],
    enabled: !!orgId && !!agentId,
    queryFn: async () => {
      const res = await fetch(inquiriesPath(orgId, agentId, "?status=open"), {
        credentials: "include",
      });
      if (!res.ok) throw new Error(`Failed to load inquiries (${res.status})`);
      return inquiriesResponseSchema.parse(await res.json());
    },
  });
