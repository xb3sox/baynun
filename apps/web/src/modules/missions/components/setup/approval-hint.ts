import type { MissionApproval, MissionChannel } from "../../lib/missions";

/** What an approval means; only WhatsApp starts with a template. */
export function approvalHint(
  approval: MissionApproval,
  channel: MissionChannel,
) {
  if (channel !== "whatsapp" && approval === "ai_drafts") {
    return "missions.review.autoFirst" as const;
  }
  if (channel !== "whatsapp" && approval === "all") {
    return "missions.review.all" as const;
  }
  return `missions.approvalHint.${approval}` as const;
}
