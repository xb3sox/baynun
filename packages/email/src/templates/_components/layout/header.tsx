import { Img } from "react-email";

/** 36 px tall with its clear space: the mark itself is 28 (docs/BRAND.md §1.1). */
const LOGO = {
  ar: { width: 98, height: 36 },
  en: { width: 119, height: 36 },
} as const;

interface HeaderProps {
  readonly origin: string;
  readonly locale: string;
  readonly name: string;
}

export const Header = ({ origin, locale, name }: HeaderProps) => {
  const language = locale === "en" ? "en" : "ar";

  return (
    <Img
      src={`${origin}/images/logo-${language}.png`}
      alt={name}
      {...LOGO[language]}
      // The font is for the name shown while images are blocked.
      className="mb-8 rounded-md text-xl font-bold"
    />
  );
};
