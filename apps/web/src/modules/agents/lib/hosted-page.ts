import * as z from "zod";

import { isolate } from "~/modules/common/records/format";

import {
  brandFill,
  contrastRatio,
  isHexColor,
  textOn,
} from "../../../../widget/src/color";
import { publicPreChatFormSchema } from "./pre-chat";

import type { CSSProperties } from "react";

/** Minimal fields for the page title, language and share image. */
export const hostedAgentPublicSchema = z.object({
  agent: z.object({
    name: z.string(),
    branding: z
      .object({ language: z.string().optional() })
      .nullable()
      .optional(),
  }),
});

/** Allow-list the public fields before crossing the server/client boundary. */
export const hostedConversationSchema = z.object({
  agent: hostedAgentPublicSchema.shape.agent.extend({
    id: z.string(),
    slug: z.string(),
    description: z.string().nullish(),
    branding: z
      .object({
        language: z.string().optional(),
        primaryColor: z.string().optional(),
        avatarUrl: z.string().optional(),
        showPoweredBy: z.boolean().optional(),
      })
      .nullish(),
    /** The business, by the name it shows in public. */
    workspaceName: z.string().optional(),
    suggestedPrompts: z.array(z.string()).optional(),
    preChatForm: publicPreChatFormSchema,
    // Opening hours; an unreadable value only hides the closed line.
    businessHoursStatus: z
      .object({
        isOpen: z.boolean(),
        outOfHoursMessage: z.string().optional(),
      })
      .optional()
      .catch(undefined),
  }),
});

export type HostedAgentPublic = z.infer<
  typeof hostedConversationSchema
>["agent"];

/** The business behind the agent, unless the agent has the same name. */
export const businessName = ({
  name,
  workspaceName,
}: Pick<HostedAgentPublic, "name" | "workspaceName">): string | null => {
  const business = workspaceName?.trim();
  return business && business.toLowerCase() !== name.trim().toLowerCase()
    ? business
    : null;
};

/** The browser tab: who answers, and for which business. */
export const hostedChatTitle = (
  agent: Pick<HostedAgentPublic, "name" | "workspaceName">,
): string => {
  const business = businessName(agent);
  return business
    ? `${isolate(agent.name)} | ${isolate(business)}`
    : agent.name;
};

/**
 * Where the hosted chat page must go so its language and direction follow
 * the agent's language; `null` when it already does (or the agent has no
 * supported language).
 */
export const hostedChatLocaleRedirect = ({
  locale,
  agentLanguage,
  locales,
  segments,
  search = "",
}: {
  locale: string;
  agentLanguage: string | null | undefined;
  locales: readonly string[];
  segments: readonly string[];
  search?: string;
}): string | null => {
  if (!agentLanguage || agentLanguage === locale) return null;
  if (!locales.includes(agentLanguage)) return null;
  const path = segments.map((s) => encodeURIComponent(s)).join("/");
  return `/${agentLanguage}/chat/${path}${search}`;
};

type BrandTheme = Record<
  | "--primary"
  | "--primary-foreground"
  | "--primary-hover-mix"
  | "--ring"
  | "--brand-edge"
  | "--brand-edge-dark",
  string
> &
  CSSProperties;

/** The page behind the chat (`--card`), light and dark. */
const SURFACE = { light: "#ffffff", dark: "#19191e" } as const;

/** A white brand on white, or an ink one in dark, has no edge of its own. */
const edgeOn = (fill: string, surface: string) =>
  contrastRatio(fill, surface) < 1.5 ? "var(--input)" : "transparent";

/**
 * The widget's theme setting (branding primary colour) as the page's primary
 * tokens: the fill of the visitor's messages and the main button, with a
 * readable text on it. It is never a text or an outline, so the focus ring
 * takes the text colour. Anything that is not a `#rrggbb` colour keeps the
 * app theme.
 */
export const readBrandTheme = (
  primaryColor: string | undefined,
): BrandTheme | undefined => {
  if (!isHexColor(primaryColor)) return undefined;
  const fill = brandFill(primaryColor);
  const foreground = textOn(fill);
  return {
    "--primary": fill,
    "--primary-foreground": foreground,
    // Away from the label: ink under white text, paper under dark text.
    "--primary-hover-mix": foreground === "#ffffff" ? "#141416" : "#f7f5f0",
    "--ring": "var(--foreground)",
    "--brand-edge": edgeOn(fill, SURFACE.light),
    "--brand-edge-dark": edgeOn(fill, SURFACE.dark),
  };
};

/**
 * The widget's own colours (`--p` and `--op` in its styles.css), for a
 * business that chose none: one look on its site and on its chat link.
 */
export const DEFAULT_BRAND =
  "[--primary:#2b2788] dark:[--primary:#a3a2ff] dark:[--primary-foreground:#0d006a]";

/** Put on every brand fill: its edge, when the colour needs one. */
export const BRAND_EDGE =
  "border border-[color:var(--brand-edge,transparent)] dark:border-[color:var(--brand-edge-dark,transparent)]";

const ARABIC_SCRIPT = /[؀-ۿݐ-ݿࢠ-ࣿ]/;

/**
 * Words of an agent name for the share image. The image renderer joins
 * Arabic letters but orders Arabic words wrongly, so each word is its own
 * box and right-to-left names lay the boxes out reversed.
 */
export const ogNameLayout = (
  name: string,
): { words: string[]; isRtl: boolean } => ({
  words: name.trim().split(/\s+/).filter(Boolean),
  isRtl: ARABIC_SCRIPT.test(name),
});
