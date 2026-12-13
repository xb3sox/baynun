/**
 * Store and booking events that send an approved WhatsApp template on their
 * own (issue #532), and the event values a template's `{{1}}`, `{{2}}`, ...
 * can be filled with. One source for the API (which validates a mapping and
 * fills the values) and the dashboard (the variable pickers). The API tests
 * assert the events match the database enum.
 */
export const WHATSAPP_EVENTS = [
  "order_created",
  "order_fulfilled",
  "appointment_booked",
] as const;

export type WhatsAppEvent = (typeof WHATSAPP_EVENTS)[number];

export const WHATSAPP_EVENT_VARIABLES = {
  order_created: [
    "customer_name",
    "order_number",
    "order_total",
    "order_status_url",
  ],
  order_fulfilled: [
    "customer_name",
    "order_number",
    "tracking_number",
    "tracking_url",
    "order_status_url",
  ],
  appointment_booked: ["customer_name", "service", "time", "zone"],
} as const satisfies Record<WhatsAppEvent, readonly string[]>;

export type WhatsAppEventVariable =
  (typeof WHATSAPP_EVENT_VARIABLES)[WhatsAppEvent][number];

/** Outcome of one event in the send log. */
export const WHATSAPP_EVENT_SEND_STATUSES = ["queued", "skipped"] as const;

export type WhatsAppEventSendStatus =
  (typeof WHATSAPP_EVENT_SEND_STATUSES)[number];

/**
 * Why an event was not sent:
 * - `no_phone`: the event carries no international phone number;
 * - `no_opt_in`: the customer never wrote to a number the event is mapped on;
 * - `opted_out`: the customer opted out of templates on that number;
 * - `template_not_approved`: no approved language of the mapped template;
 * - `template_variables`: the template needs more values than are mapped;
 * - `missing_value`: a mapped value is empty for this event.
 */
export const WHATSAPP_EVENT_SKIP_REASONS = [
  "no_phone",
  "no_opt_in",
  "opted_out",
  "template_not_approved",
  "template_variables",
  "missing_value",
] as const;

export type WhatsAppEventSkipReason =
  (typeof WHATSAPP_EVENT_SKIP_REASONS)[number];

/**
 * Whether the store sends a mapped order event, checked when it is saved:
 * `subscribed`, `not_connected` (no store is connected), or `failed` (the
 * store refused the subscription; reconnecting it may be needed).
 */
export const STORE_EVENTS_STATUSES = [
  "subscribed",
  "not_connected",
  "failed",
] as const;

export type StoreEventsStatus = (typeof STORE_EVENTS_STATUSES)[number];

export function isWhatsAppEvent(value: string): value is WhatsAppEvent {
  return (WHATSAPP_EVENTS as readonly string[]).includes(value);
}
