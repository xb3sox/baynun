/**
 * What product analytics and error reports may carry (#1029): no message
 * text, no customer names, no sign-in or reset tokens. PostHog keeps the
 * options of its first start, whichever package makes it, so every PostHog
 * client in the repo uses these options and `scrubTelemetryEvent`.
 */

const REDACTED = "[redacted]";
const MESSAGE_REMOVED = "[message removed]";

/** Links whose path holds a secret: shared demos, webhooks, password reset. */
const SECRET_PATHS = [
  /^((?:https?:\/\/[^/]+)?(?:\/[a-z]{2})?\/(?:api\/)?demo\/)[^/]+/,
  /(\/api\/.*\/(?:inbound|bot|reset-password)\/)[^/]+/,
];

/** Random-looking path segments (generated ids and tokens), not slugs. */
const RANDOM_SEGMENT =
  /^(?:(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w-]{20,}|[\da-f]{32,})$/;

/** Only campaign labels survive; any other parameter may be a secret. */
const isSafeParam = (param: string) => /^utm_[a-z]+=/.test(param);

/** Removes secrets and typed text from a URL or path, keeping the page. */
export const scrubAddress = (address: string): string => {
  const [withoutHash = ""] = address.split("#", 1);
  const [page = "", ...rest] = withoutHash.split("?");
  const query = rest.join("?").split("&").filter(isSafeParam).join("&");

  const path = SECRET_PATHS.reduce(
    (current, pattern) => current.replace(pattern, `$1${REDACTED}`),
    page,
  )
    .split("/")
    .map((segment) => (RANDOM_SEGMENT.test(segment) ? REDACTED : segment))
    .join("/");

  return query ? `${path}?${query}` : path;
};

/** PostHog spells these `$current_url`, `$initial_referrer`, `$pathname`... */
const ADDRESS_KEY = /(?:url|referrer|pathname)$|^path$/i;
const ERROR_NAME = /^[A-Za-z][\w.]{0,63}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype;

const scrubValue = (key: string, value: unknown): unknown => {
  if (typeof value === "string") {
    return ADDRESS_KEY.test(key) || /^https?:\/\//i.test(value)
      ? scrubAddress(value)
      : value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => scrubValue(key, item));
  }
  return isRecord(value) ? scrubRecord(value) : value;
};

const scrubRecord = (record: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, scrubValue(key, value)]),
  );

/** An error message can quote anything (a failed query holds its values). */
const withoutMessage = (exception: unknown): unknown =>
  isRecord(exception)
    ? {
        ...exception,
        type:
          typeof exception.type === "string" && ERROR_NAME.test(exception.type)
            ? exception.type
            : "Error",
        value: MESSAGE_REMOVED,
      }
    : MESSAGE_REMOVED;

const scrubProperties = (properties: Record<string, unknown>) => {
  // The page title and error breadcrumbs are free text.
  const { title: _title, $exception_steps: _steps, ...rest } = properties;
  const exceptions = rest.$exception_list;

  // The worker sends only messages it has already sanitized (#702).
  if (Array.isArray(exceptions) && rest.service !== "worker") {
    rest.$exception_list = exceptions.map(withoutMessage);
  }

  return scrubRecord(rest);
};

/** The parts of a PostHog event (browser and Node) that hold data. */
interface TelemetryEvent {
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

/** `before_send` of every PostHog client: the last step before sending. */
export const scrubTelemetryEvent = <T extends TelemetryEvent>(
  event: T | null,
): T | null => {
  if (!event) {
    return null;
  }

  const target: TelemetryEvent = event;
  if (target.properties) target.properties = scrubProperties(target.properties);
  if (target.$set) target.$set = scrubRecord(target.$set);
  if (target.$set_once) target.$set_once = scrubRecord(target.$set_once);

  return event;
};

/** Privacy options for every `posthog.init` in the browser. */
export const postHogPrivacyOptions = {
  before_send: scrubTelemetryEvent,
  autocapture: false,
  // The analytics provider sends page views itself.
  capture_pageview: false,
  capture_heatmaps: false,
  disable_session_recording: true,
  enable_recording_console_log: false,
  mask_all_text: true,
  mask_all_element_attributes: true,
  disable_capture_url_hashes: true,
  // No remote scripts, and no remote settings that could turn a feature on.
  // /flags would also send the first address without `before_send`.
  disable_external_dependency_loading: true,
  advanced_disable_flags: true,
  error_tracking: { exception_steps: { enabled: false } },
};
