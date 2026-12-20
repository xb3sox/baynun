import { db } from "@workspace/db/server";

import {
  marginConfigFromEnv,
  marginPeriod,
  monthBounds,
  whatsappCategoryOf,
} from "../admin/margins/calc";
import { getWorkspaceWhatsAppTemplateCounts } from "../admin/margins/queries";

import type {
  MarginConfig,
  MarginEnv,
  WhatsAppTemplateCount,
} from "../admin/margins/calc";

/** The month's WhatsApp template fees billed to one workspace (#413). */
export interface WorkspaceWhatsAppFees {
  /** Delivered or read template messages this UTC month. */
  readonly messages: number;
  /** Fees in halalas (SAR minor units), rounded once. */
  readonly amount: number;
  readonly currency: "sar";
}

/**
 * Whether WhatsApp template fees are passed through to workspaces: an owner
 * decision (`WHATSAPP_FEES_PASS_THROUGH=true`). Off by default, so the usage
 * page never shows Baynun's own cost estimate as a charge.
 */
export const isWhatsAppFeePassThrough = (source: MarginEnv = process.env) =>
  source.WHATSAPP_FEES_PASS_THROUGH?.trim().toLowerCase() === "true";

/**
 * Template counts priced with the margin report's rate card (#588,
 * `WHATSAPP_TEMPLATE_FEES_USD`) and converted to SAR at
 * `BILLING_SAR_PER_USD`: the same cost model, shown in SAR.
 */
export function shapeWhatsAppFees(
  counts: readonly WhatsAppTemplateCount[],
  config: Pick<MarginConfig, "whatsappFeesUsd" | "sarPerUsd">,
): WorkspaceWhatsAppFees {
  let messages = 0;
  let usd = 0;
  for (const row of counts) {
    if (row.count <= 0) continue;
    messages += row.count;
    usd += row.count * config.whatsappFeesUsd[whatsappCategoryOf(row.category)];
  }
  return {
    messages,
    amount: Math.round(usd * config.sarPerUsd * 100),
    currency: "sar",
  };
}

/**
 * This UTC month's WhatsApp fees for a workspace, or null while fees are not
 * passed through (the usage page then hides the line).
 */
export async function getWorkspaceWhatsAppFees(
  workspaceId: string,
  {
    now = new Date(),
    source = process.env,
  }: { now?: Date; source?: MarginEnv } = {},
): Promise<WorkspaceWhatsAppFees | null> {
  // No workspace, no fees: never fall back to every workspace's messages.
  if (!workspaceId || !isWhatsAppFeePassThrough(source)) return null;
  const { start, end } = monthBounds(marginPeriod(now));
  const counts = await getWorkspaceWhatsAppTemplateCounts(
    db,
    start,
    end,
    workspaceId,
  );
  return shapeWhatsAppFees(counts, marginConfigFromEnv(source));
}
