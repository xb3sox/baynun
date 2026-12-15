import { isFlagEnabled } from "./env";
import { Flag } from "./keys";

const envFlag = (flag: Parameters<typeof isFlagEnabled>[0]) =>
  ({
    disabled: false,
    variants: {
      on: true,
      off: false,
    },
    defaultVariant: isFlagEnabled(flag) ? "on" : "off",
  }) as const;

export const inMemoryConfig = {
  [Flag.DEMO]: {
    disabled: false,
    variants: {
      on: true,
      off: false,
    },
    defaultVariant: "on",
  },
  [Flag.WHATSAPP_CONNECT]: envFlag(Flag.WHATSAPP_CONNECT),
  [Flag.COMPETITOR_PAGES]: envFlag(Flag.COMPETITOR_PAGES),
} as const;
