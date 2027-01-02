import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { BRAND_COLORS } from "@workspace/shared/constants";

import { arabicLine } from "~/lib/og-arabic";
import { OG_IMAGE_SIZE } from "~/lib/seo";
import { ogNameLayout } from "~/modules/agents/lib/hosted-page";
import { OUTLINES } from "~/modules/common/wordmark";

/**
 * The site's share pictures (1200x630): logo and approved share line (BRAND
 * §1.2), one stored file per language. `scripts/generate-og.mjs` draws both.
 */
const SITE = {
  ar: readFile(join(process.cwd(), "src/assets/og/og-ar.png")),
  en: readFile(join(process.cwd(), "src/assets/og/og-en.png")),
};

export const renderOgImage = async (locale: string) =>
  new Response(new Uint8Array(await (locale === "ar" ? SITE.ar : SITE.en)), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });

/**
 * IBM Plex Sans Arabic Bold (SIL OFL 1.1, see IBMPlexSansArabic-OFL.txt):
 * covers Arabic and Latin, so one file draws any name. Loaded once.
 */
const font = readFile(
  join(process.cwd(), "src/assets/fonts/IBMPlexSansArabic-Bold.ttf"),
);

/** The logo (BRAND §1.1): mark, then name; the mark is on the right in Arabic. */
const Logo = ({ language }: { language: "ar" | "en" }) => {
  const { viewBox, em, path } = OUTLINES[language];
  const [, , width = 1, height = 1] = viewBox.split(" ").map(Number);
  const lineBox = 32 * em;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: language === "ar" ? "row-reverse" : "row",
        alignItems: "center",
        gap: 10,
      }}
    >
      <svg width={36} height={36} viewBox="10 10 80 80">
        <path
          d="M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13Z"
          fill="#141416"
        />
        <path
          d="M85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z"
          fill={BRAND_COLORS.indigo}
        />
      </svg>
      <svg
        width={(lineBox * width) / height}
        height={lineBox}
        viewBox={viewBox}
      >
        <path d={path} fill="#141416" />
      </svg>
    </div>
  );
};

/** A name in lines. One ends at a lone dash or bar, or after 26 letters. */
export const nameLines = (name: string) =>
  name
    .split(/ [-–—|·•] /)
    .flatMap((part) => part.match(/\S.{0,25}(?= |$)|\S+/gu) ?? []);

/**
 * Share picture of a hosted chat link: the agent's name, signed with the
 * logo. Falls back to the site's own when the agent is unknown.
 */
export const renderHostedAgentOgImage = async (
  locale: string,
  agentName: string | undefined,
) => {
  if (!agentName) return renderOgImage(locale);
  const { words, isRtl } = ogNameLayout(agentName);
  const lines = nameLines(words.join(" "));
  const longest = Math.max(...lines.map((line) => line.length));

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        background: BRAND_COLORS.paper,
        color: BRAND_COLORS.ink,
        fontFamily: "Plex",
        // As large as the longest line and the number of lines allow.
        fontSize: Math.min(104, 1560 / longest, 244 / lines.length),
        lineHeight: 1.35,
        textAlign: "center",
      }}
    >
      {lines.map((line, index) => (
        <div
          key={index}
          style={{
            maxWidth: 1040,
            // A drawn Arabic line cannot wrap: its end is on the left.
            whiteSpace: isRtl ? "nowrap" : "normal",
            wordBreak: "break-word",
          }}
        >
          {isRtl ? arabicLine(line) : line}
        </div>
      ))}
      <div style={{ display: "flex", position: "absolute", bottom: 64 }}>
        <Logo language={locale === "ar" ? "ar" : "en"} />
      </div>
    </div>,
    {
      ...OG_IMAGE_SIZE,
      fonts: [{ name: "Plex", data: await font, style: "normal", weight: 700 }],
    },
  );
};
