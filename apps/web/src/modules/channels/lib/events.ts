import {
  WHATSAPP_EVENT_SKIP_REASONS,
  WHATSAPP_EVENT_VARIABLES,
} from "@workspace/shared/constants";

import type {
  StoreEventsStatus,
  WhatsAppEvent,
  WhatsAppEventSkipReason,
  WhatsAppEventVariable,
} from "@workspace/shared/constants";

/** The owner's unsaved choice for one event (#532). */
export interface EventDraft {
  templateId: string;
  /** The event value for `{{1}}`, `{{2}}`, ...; "" when not chosen yet. */
  variables: string[];
}

export interface SavedEventTemplate {
  event: string;
  templateId: string;
  variables: string[];
  enabled: boolean;
}

export const EMPTY_EVENT_DRAFT: EventDraft = { templateId: "", variables: [] };

export function eventDraftFrom(saved: SavedEventTemplate | undefined) {
  return saved
    ? { templateId: saved.templateId, variables: [...saved.variables] }
    : EMPTY_EVENT_DRAFT;
}

/** The values an event can fill a template with, in display order. */
export function eventVariables(
  event: WhatsAppEvent,
): readonly WhatsAppEventVariable[] {
  return WHATSAPP_EVENT_VARIABLES[event];
}

/**
 * A draft for a newly picked template: one slot per template variable,
 * prefilled in the event's own order so common templates need no edits.
 */
export function pickEventTemplate(
  event: WhatsAppEvent,
  templateId: string,
  variableCount: number,
): EventDraft {
  const values = eventVariables(event);
  return {
    templateId,
    variables: Array.from(
      { length: variableCount },
      (_, index) => values[index] ?? "",
    ),
  };
}

export function setEventVariable(
  draft: EventDraft,
  index: number,
  value: string,
): EventDraft {
  return {
    ...draft,
    variables: draft.variables.map((current, i) =>
      i === index ? value : current,
    ),
  };
}

/** Savable: a template is chosen and every variable has an event value. */
export function canSaveEventDraft(
  event: WhatsAppEvent,
  draft: EventDraft,
  variableCount: number | undefined,
): boolean {
  const allowed: readonly string[] = eventVariables(event);
  return (
    draft.templateId !== "" &&
    variableCount === draft.variables.length &&
    draft.variables.every((value) => allowed.includes(value))
  );
}

export function isEventDraftChanged(
  draft: EventDraft,
  saved: SavedEventTemplate | undefined,
): boolean {
  if (!saved) return draft.templateId !== "";
  return (
    draft.templateId !== saved.templateId ||
    draft.variables.join("\u0000") !== saved.variables.join("\u0000")
  );
}

/** Translation key of a send log row's outcome. */
export function eventSendStateKey(send: {
  status: string;
  deliveryStatus: string | null;
}): "skipped" | "failed" | "delivered" | "sent" | "queued" {
  if (send.status !== "queued") return "skipped";
  switch (send.deliveryStatus) {
    case "failed":
      return "failed";
    case "delivered":
    case "read":
      return "delivered";
    case "sent":
      return "sent";
    default:
      return "queued";
  }
}

/** Translation key of a skip reason; "unknown" for one this build lacks. */
export function eventSkipReasonKey(
  reason: string | null,
): WhatsAppEventSkipReason | "unknown" {
  return (
    WHATSAPP_EVENT_SKIP_REASONS.find((known) => known === reason) ?? "unknown"
  );
}

/**
 * Translation key of the warning after saving an order event the store does
 * not send yet; null when it does, or the event is not a store's.
 */
export function storeEventsWarningKey(
  status: StoreEventsStatus | null | undefined,
): "storeNotConnected" | "storeRefused" | null {
  if (status === "not_connected") return "storeNotConnected";
  if (status === "failed") return "storeRefused";
  return null;
}
