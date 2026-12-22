import type { TranslationKey } from "@workspace/i18n";

export interface NavigationProps {
  readonly links: readonly {
    readonly label: TranslationKey;
    readonly href: string;
  }[];
}
