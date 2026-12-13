/**
 * Telegram Bot API port (issue #522). The channel talks only to the
 * `TelegramClient` interface; `createFetchTelegramClient` is the plain-fetch
 * implementation (no SDK). Tests install a fake with
 * `setTelegramClientForTest`, so CI never reaches Telegram.
 *
 * The bot token is part of every Bot API URL: it is never logged, and no
 * error this module returns carries it.
 */
import { NodeEnv } from "@workspace/shared/constants";

import { env } from "../../../env";

/** Telegram's own text limit; also caps forged oversized bodies. */
export const MAX_TELEGRAM_TEXT_CHARS = 4096;

const API_BASE = "https://api.telegram.org";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_DESCRIPTION_CHARS = 200;

export interface TelegramBotInfo {
  id: string;
  username: string | null;
  firstName: string;
}

/** One inline keyboard button; `callbackData` is at most 64 bytes. */
export interface TelegramButton {
  text: string;
  callbackData: string;
}

/**
 * - `retryable`: Telegram certainly did not act (429, its own 5xx answer).
 * - `permanent`: it will not succeed as is (revoked token, blocked bot, bad
 *   request).
 * - `ambiguous`: the request may have been acted on (timeout or connection
 *   loss after it left, an unreadable answer): never re-sent automatically.
 */
export type TelegramFailureKind = "retryable" | "permanent" | "ambiguous";

export interface TelegramFailure {
  ok: false;
  kind: TelegramFailureKind;
  /** Stable machine code, e.g. `unauthorized`, `blocked`, `rate_limited`. */
  code: string;
  /** Safe, staff-facing detail (never the token). */
  message: string;
  /** Telegram's `error_code` (an HTTP status) when it answered. */
  providerCode: number | null;
  retryAfterSec?: number;
}

export type TelegramResult<T> = { ok: true; value: T } | TelegramFailure;

export interface TelegramClient {
  getMe(token: string): Promise<TelegramResult<TelegramBotInfo>>;
  setWebhook(
    token: string,
    input: { url: string; secretToken: string; allowedUpdates: string[] },
  ): Promise<TelegramResult<true>>;
  deleteWebhook(token: string): Promise<TelegramResult<true>>;
  sendMessage(
    token: string,
    input: { chatId: string; text: string; buttons?: TelegramButton[] },
  ): Promise<TelegramResult<{ messageId: number }>>;
  sendPhoto(
    token: string,
    input: {
      chatId: string;
      /** HTTPS URL Telegram fetches itself (we never fetch it). */
      photoUrl: string;
      caption?: string;
      buttons?: TelegramButton[];
    },
  ): Promise<TelegramResult<{ messageId: number }>>;
  answerCallbackQuery(
    token: string,
    callbackQueryId: string,
  ): Promise<TelegramResult<true>>;
  /** `getFile`, then the file bytes; refused above `maxBytes`. */
  downloadFile(
    token: string,
    fileId: string,
    maxBytes: number,
  ): Promise<TelegramResult<{ bytes: Uint8Array; filePath: string }>>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function failure(
  kind: TelegramFailureKind,
  code: string,
  message: string,
  providerCode: number | null = null,
  retryAfterSec?: number,
): TelegramFailure {
  return {
    ok: false,
    kind,
    code,
    message,
    providerCode,
    ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
  };
}

/** Maps Telegram's `{ ok: false, error_code, description }` answer. */
export function mapTelegramError(
  status: number,
  body: Record<string, unknown> | null,
): TelegramFailure {
  const errorCode =
    typeof body?.error_code === "number" ? body.error_code : status;
  const description =
    typeof body?.description === "string"
      ? body.description.slice(0, MAX_DESCRIPTION_CHARS)
      : `Telegram answered ${status}`;
  if (errorCode === 401 || errorCode === 404) {
    // 404 is Telegram's answer to a malformed token.
    return failure("permanent", "unauthorized", description, errorCode);
  }
  if (errorCode === 403) {
    return failure("permanent", "blocked", description, errorCode);
  }
  if (errorCode === 429) {
    const retryAfter = asRecord(body?.parameters)?.retry_after;
    return failure(
      "retryable",
      "rate_limited",
      description,
      errorCode,
      typeof retryAfter === "number" ? retryAfter : undefined,
    );
  }
  if (errorCode >= 500) {
    // Telegram's own JSON error: it did not act. A bare 5xx (a proxy) may
    // have, so it is ambiguous (see `call`).
    return failure("retryable", "provider_error", description, errorCode);
  }
  return failure("permanent", "bad_request", description, errorCode);
}

function toKeyboard(buttons: TelegramButton[] | undefined) {
  if (!buttons || buttons.length === 0) return undefined;
  // One button per row: long Arabic labels stay readable.
  return {
    inline_keyboard: buttons.map((button) => [
      { text: button.text, callback_data: button.callbackData },
    ]),
  };
}

function done(result: TelegramResult<unknown>): TelegramResult<true> {
  return result.ok ? { ok: true, value: true } : result;
}

/** Plain-fetch Bot API client. `fetchImpl` is injectable for tests. */
export function createFetchTelegramClient(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): TelegramClient {
  async function call(
    token: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<TelegramResult<unknown>> {
    let res: Response;
    try {
      res = await fetchImpl(`${API_BASE}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // The error may embed the URL (and so the token): only its class.
      const timedOut = (error as Error)?.name === "TimeoutError";
      return failure(
        "ambiguous",
        timedOut ? "timeout" : "network_error",
        timedOut ? "Telegram did not answer in time" : "Telegram unreachable",
      );
    }
    let body: Record<string, unknown> | null = null;
    try {
      body = asRecord(await res.json());
    } catch {
      body = null;
    }
    if (body?.ok === true) return { ok: true, value: body.result };
    if (!body) {
      return failure(
        res.status >= 500 || res.ok ? "ambiguous" : "permanent",
        res.status >= 500 || res.ok ? "provider_unreadable" : "bad_request",
        `Telegram answered ${res.status} without a readable body`,
        res.status,
      );
    }
    return mapTelegramError(res.status, body);
  }

  function sentMessageId(
    result: TelegramResult<unknown>,
  ): TelegramResult<{ messageId: number }> {
    if (!result.ok) return result;
    const messageId = asRecord(result.value)?.message_id;
    return typeof messageId === "number"
      ? { ok: true, value: { messageId } }
      : failure("ambiguous", "provider_unreadable", "No message id returned");
  }

  return {
    async getMe(token) {
      const result = await call(token, "getMe", {});
      if (!result.ok) return result;
      const bot = asRecord(result.value);
      const id = bot?.id;
      if (typeof id !== "number" || bot?.is_bot !== true) {
        return failure("permanent", "bad_request", "Not a bot account");
      }
      return {
        ok: true,
        value: {
          id: String(id),
          username: typeof bot.username === "string" ? bot.username : null,
          firstName: typeof bot.first_name === "string" ? bot.first_name : "",
        },
      };
    },
    async setWebhook(token, input) {
      return done(
        await call(token, "setWebhook", {
          url: input.url,
          secret_token: input.secretToken,
          allowed_updates: input.allowedUpdates,
          // A reconnect never replays what was queued for an old owner.
          drop_pending_updates: true,
        }),
      );
    },
    async deleteWebhook(token) {
      return done(
        await call(token, "deleteWebhook", { drop_pending_updates: true }),
      );
    },
    async sendMessage(token, input) {
      const markup = toKeyboard(input.buttons);
      return sentMessageId(
        await call(token, "sendMessage", {
          chat_id: input.chatId,
          text: input.text,
          ...(markup ? { reply_markup: markup } : {}),
        }),
      );
    },
    async sendPhoto(token, input) {
      const markup = toKeyboard(input.buttons);
      return sentMessageId(
        await call(token, "sendPhoto", {
          chat_id: input.chatId,
          photo: input.photoUrl,
          ...(input.caption ? { caption: input.caption } : {}),
          ...(markup ? { reply_markup: markup } : {}),
        }),
      );
    },
    async answerCallbackQuery(token, callbackQueryId) {
      return done(
        await call(token, "answerCallbackQuery", {
          callback_query_id: callbackQueryId,
        }),
      );
    },
    async downloadFile(token, fileId, maxBytes) {
      const result = await call(token, "getFile", { file_id: fileId });
      if (!result.ok) return result;
      const file = asRecord(result.value);
      const filePath = file?.file_path;
      if (typeof filePath !== "string" || !/^[\w./-]{1,256}$/.test(filePath)) {
        return failure("permanent", "file_unavailable", "File not available");
      }
      if (typeof file?.file_size === "number" && file.file_size > maxBytes) {
        return failure("permanent", "file_too_large", "File is too large");
      }
      let res: Response;
      try {
        res = await fetchImpl(`${API_BASE}/file/bot${token}/${filePath}`, {
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        return failure("retryable", "network_error", "Telegram unreachable");
      }
      if (!res.ok) {
        return failure(
          "permanent",
          "file_unavailable",
          `Telegram answered ${res.status}`,
          res.status,
        );
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        return failure("permanent", "file_too_large", "File is too large");
      }
      return { ok: true, value: { bytes, filePath } };
    },
  };
}

let testClient: TelegramClient | null = null;
let defaultClient: TelegramClient | null = null;

/** The client every Telegram call goes through (a fake under test). */
export function getTelegramClient(): TelegramClient {
  if (testClient) return testClient;
  defaultClient ??= createFetchTelegramClient();
  return defaultClient;
}

/** Test hook: installs a fake client (null restores the real one). */
export function setTelegramClientForTest(client: TelegramClient | null) {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  testClient = client;
}
