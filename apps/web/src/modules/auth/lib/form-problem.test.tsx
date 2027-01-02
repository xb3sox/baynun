// @vitest-environment jsdom
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ERROR_MESSAGES, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";

import { shownInForm, useFormProblem } from "./form-problem";

import type { FormProblem } from "./form-problem";

const log = vi.hoisted(() => vi.fn<(...line: unknown[]) => void>());

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@workspace/shared/logger", () => ({ logger: { error: log } }));

const problemOf = (error: unknown): FormProblem | null => {
  const Probe = () => JSON.stringify(useFormProblem(error));
  const host = document.createElement("div");
  host.innerHTML = renderToString(<Probe />);
  return JSON.parse(host.textContent) as FormProblem | null;
};

describe("useFormProblem", () => {
  it("shows the server's message, wrapped by the auth client or not", () => {
    const answer = { code: "auth:error.code.invalid", message: "Wrong code." };
    const expected = { message: "Wrong code.", isPassword: false };
    expect(problemOf({ error: answer })).toEqual(expected);
    expect(problemOf(answer)).toEqual(expected);
  });

  it("translates the answers the server gives in English only", () => {
    expect(
      problemOf({
        error: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid" },
      }),
    ).toEqual({
      message: "auth:error.credentials.wrong",
      isPassword: false,
      isCredentials: true,
    });
    expect(
      problemOf({ error: { code: "INVALID_TOKEN", message: "Invalid token" } }),
    ).toEqual({
      message: "auth:account.password.update.invalid",
      isPassword: false,
    });
  });

  it("puts a breached password under its field", () => {
    expect(
      problemOf({
        error: { code: ERROR_MESSAGES.PASSWORD_COMPROMISED, message: "Leak" },
      }),
    ).toEqual({ message: "Leak", isPassword: true });
  });

  it("falls back to a general message, never an empty line", () => {
    expect(problemOf({ error: { status: 500 } })).toEqual({
      message: "error.general",
      isPassword: false,
    });
  });

  it("never shows a library's own words", () => {
    const general = { message: "error.general", isPassword: false };
    expect(problemOf(new TypeError("Failed to fetch"))).toEqual(general);
    expect(problemOf({ error: { status: 500, message: "boom" } })).toEqual(
      general,
    );
    const tooMany = {
      message: "auth:error.code.tooManyAttempts",
      isPassword: false,
    };
    const message = "Too many requests. Please try again later.";
    expect(problemOf({ error: { status: 429, message } })).toEqual(tooMany);
    expect(problemOf({ status: 429, error: { message } })).toEqual(tooMany);
  });

  it("stays quiet without an error, and when the waitlist opens instead", () => {
    expect(problemOf(null)).toBeNull();
    expect(problemOf({ error: { code: SIGNUP_INVITE_REQUIRED } })).toBeNull();
  });
});

const fail = (error: unknown) => shownInForm.onError(error as Error);

describe("shownInForm", () => {
  beforeEach(() => log.mockClear());

  it("does not log a refusal the form explains", () => {
    fail({ status: 401, error: { code: "INVALID_EMAIL_OR_PASSWORD" } });
    fail({ status: 429, error: { message: "Too many requests." } });
    fail({
      status: 400,
      error: { code: ERROR_MESSAGES.PASSWORD_COMPROMISED, message: "Leak" },
    });
    fail({ status: 403, error: { code: SIGNUP_INVITE_REQUIRED } });
    expect(log).not.toHaveBeenCalled();
  });

  it("logs what is broken", () => {
    fail(new TypeError("Failed to fetch"));
    expect(log).toHaveBeenLastCalledWith("Failed to fetch", {
      name: "TypeError",
    });
    fail({ status: 500, error: { message: "boom" } });
    expect(log).toHaveBeenLastCalledWith("boom", { name: undefined });
    fail({ status: 500, error: { code: "INTERNAL", message: "down" } });
    expect(log).toHaveBeenLastCalledWith("down", { name: undefined });
    expect(log).toHaveBeenCalledTimes(3);
  });
});
