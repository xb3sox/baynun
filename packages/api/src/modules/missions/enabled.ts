import { aiConfig, isChatLive } from "../ai/provider";

import type { AiConfig } from "../ai/provider";

/**
 * Missions judge replies and draft follow-ups with the model: they run, and
 * can be created, only with a live one (never the offline fallback).
 */
export function isMissionsEnabled(config: AiConfig = aiConfig): boolean {
  return isChatLive(config);
}
