import { ERROR_MESSAGES, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { useTranslation } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

export interface FormProblem {
  readonly message: string;
  /** About the chosen password itself, so it belongs under that field. */
  readonly isPassword: boolean;
  /** The email and the password do not belong together. */
  readonly isCredentials?: boolean;
}

interface Answer {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly status?: unknown;
}

const isAnswer = (value: unknown): value is Answer & { error?: unknown } =>
  typeof value === "object" && value !== null;

/** The auth client wraps the server's answer in `error`. */
const answerOf = (error: unknown): Answer | null => {
  if (!isAnswer(error)) return null;
  return isAnswer(error.error)
    ? { status: error.status, ...error.error }
    : error;
};

/** The auth client is already opening the waitlist for this one (#1030). */
const isHandledElsewhere = (answer: Answer) =>
  answer.code === SIGNUP_INVITE_REQUIRED;

/** A new account needs an invitation, and this address has none. */
export const isInviteRequired = (error: unknown) => {
  const answer = answerOf(error);
  return answer !== null && isHandledElsewhere(answer);
};

/**
 * What a form says about a refused request, or `null`. A message with a code is
 * our own server's and already in the page's language. One without is the
 * browser's or a library's, in English: it is never shown.
 */
export const useFormProblem = (error: unknown): FormProblem | null => {
  const { t } = useTranslation(["common", "auth"]);
  const answer = answerOf(error);
  if (!answer || isHandledElsewhere(answer)) return null;

  // The two answers the server gives in English only.
  if (answer.code === "INVALID_EMAIL_OR_PASSWORD") {
    return {
      message: t("auth:error.credentials.wrong"),
      isPassword: false,
      isCredentials: true,
    };
  }
  if (answer.code === "INVALID_TOKEN") {
    return {
      message: t("auth:account.password.update.invalid"),
      isPassword: false,
    };
  }

  if (!answer.code && answer.status === 429) {
    return { message: t("auth:error.code.tooManyAttempts"), isPassword: false };
  }

  return {
    message:
      answer.code && typeof answer.message === "string" && answer.message
        ? answer.message
        : t("error.general"),
    isPassword: answer.code === ERROR_MESSAGES.PASSWORD_COMPROMISED,
  };
};

/** The server answered, and the answer is no: a wrong password, too many tries. */
const isRefusal = ({ code, status }: Answer) =>
  status === 429 ||
  (Boolean(code) && !(typeof status === "number" && status >= 500));

/**
 * For a mutation whose form shows the problem itself. It takes the place of
 * the app-wide handler, which would show a toast as well. Only a fault is worth
 * a line in the log, never a mistyped password.
 */
export const shownInForm = {
  onError: (error: Error) => {
    const answer = answerOf(error);
    if (!answer || isHandledElsewhere(answer) || isRefusal(answer)) return;
    logger.error(
      typeof answer.message === "string" ? answer.message : error.message,
      { name: error.name },
    );
  },
};
