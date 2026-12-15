import { Flag } from "./keys";

// Node and Next.js both provide `process.env`; this package has no Node types.
declare const process: { env: Record<string, string | undefined> };

/**
 * Beta flags set from the environment (#849), off unless the variable is
 * exactly "true". Each read is a literal `process.env.NEXT_PUBLIC_*` so
 * Next.js inlines it at build time in server and client code alike: set the
 * variable before `next build`. See `docs/MARKETING_HONESTY.md`.
 */
const ENV_FLAGS = {
  [Flag.WHATSAPP_CONNECT]: () => process.env.NEXT_PUBLIC_FLAG_WHATSAPP_CONNECT,
  [Flag.COMPETITOR_PAGES]: () => process.env.NEXT_PUBLIC_FLAG_COMPETITOR_PAGES,
} as const;

export type EnvFlag = keyof typeof ENV_FLAGS;

export const isFlagEnabled = (flag: EnvFlag): boolean =>
  ENV_FLAGS[flag]() === "true";
