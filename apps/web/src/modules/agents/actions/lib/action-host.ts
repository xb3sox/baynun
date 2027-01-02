import type { AgentAction } from "./actions-api";

/** The host an action calls, for a row. The address itself when it has none. */
export function actionHost(action: AgentAction): string {
  const url = action.config.urlTemplate ?? "";
  return /^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? url;
}
