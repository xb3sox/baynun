/**
 * Ticked on a new webhook in settings: an event every customer chat fires.
 * `message.created` is for public API answers only (#1082).
 */
export const DEFAULT_WEBHOOK_EVENTS = ["conversation.created"] as const;
