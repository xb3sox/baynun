import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { isKey } from "@workspace/i18n";
import { getTranslation } from "@workspace/i18n/server";

import { toApiError } from "../lib/api-error";
import { useApiErrorText } from "./use-api-error-text";

/**
 * Issue #128: the new-agent flow's errors say what to do next. The API's
 * `onError` fills `message` for every failure, so these tests send the same
 * bodies it builds (the code and its translation in the request's locale)
 * and read the sentence the hook gives the UI.
 */

const state = vi.hoisted((): { t?: unknown } => ({}));

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t }),
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { emailVerified: true } } }),
  },
}));

const LOCALES = ["en", "ar"] as const;

/** What `onError` answers for an `HttpException` with a code and no message. */
const apiFailure = async (locale: string, status: number, code: string) => {
  const { t, i18n } = await getTranslation({ locale });
  if (!isKey(code, i18n)) throw new Error(`unknown API code ${code}`);
  return toApiError(
    new Response(JSON.stringify({ code, message: t(code), status }), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
};

function Probe({
  error,
  onText,
}: {
  error: unknown;
  onText: (text: string) => void;
}) {
  onText(useApiErrorText()(error));
  return null;
}

/** The sentence the UI shows for `error` in `locale`. */
const shown = async (locale: string, error: unknown) => {
  const { t } = await getTranslation({ locale, ns: "dashboard" });
  state.t = t;
  let text = "";
  renderToStaticMarkup(
    <Probe
      error={error}
      onText={(value) => {
        text = value;
      }}
    />,
  );
  return text;
};

const flowText = async (locale: string, kind: "forbidden" | "server") => {
  const { t } = await getTranslation({ locale, ns: "dashboard" });
  return t(`agents.create.errors.${kind}`);
};

describe("useApiErrorText", () => {
  // The first server i18n instance can give up waiting for the JSON imports;
  // load them once so every test reads complete translations.
  beforeAll(async () => {
    await Promise.all(LOCALES.map((locale) => getTranslation({ locale })));
  });

  it.each(LOCALES)(
    "%s: a permission refusal says who can help",
    async (locale) => {
      const error = await apiFailure(locale, 403, "error.forbidden");
      const text = await shown(locale, error);
      expect(error.message).not.toBe("");
      expect(text).not.toBe(error.message);
      expect(text).toBe(await flowText(locale, "forbidden"));
    },
  );

  it.each(LOCALES)(
    "%s: an unexpected server failure says to wait and retry",
    async (locale) => {
      const error = await apiFailure(locale, 500, "common:error.general");
      const text = await shown(locale, error);
      expect(error.message).not.toBe("");
      expect(text).not.toBe(error.message);
      expect(text).toBe(await flowText(locale, "server"));
    },
  );

  it("shows the fix sentence in English", async () => {
    expect(
      await shown("en", await apiFailure("en", 403, "error.forbidden")),
    ).toContain("Ask a workspace owner or admin.");
    expect(
      await shown("en", await apiFailure("en", 500, "common:error.general")),
    ).toContain("Wait a moment, then try again.");
  });

  it("keeps the API's own sentence for a specific failure", async () => {
    const error = await apiFailure("en", 403, "error.twoFactorRequired");
    expect(error.message).toContain("Turn it on at");
    expect(await shown("en", error)).toBe(error.message);
  });
});
