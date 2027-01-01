"use client";

import { useMemo } from "react";
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
} from "streamdown";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";

import { rehypeBidiIsolate } from "./bidi";
import { remarkHtmlAsText, remarkSoftBreaks, safeHref } from "./policy";

import type { ComponentProps } from "react";
import type { Components, StreamdownProps } from "streamdown";

type PluginList = NonNullable<StreamdownProps["rehypePlugins"]>;

// Streamdown's harden entry is `[plugin, options]`; reuse its plugin with our
// options instead of the permissive defaults (every prefix, data: images).
const [harden] = defaultRehypePlugins.harden as [PluginList[number], unknown];

// No `raw`: HTML is never parsed. `sanitize` stays as a second line.
// harden is a backstop only; the components below are the enforcement point.
const REHYPE_PLUGINS: PluginList = [
  defaultRehypePlugins.sanitize,
  [
    harden,
    {
      allowedLinkPrefixes: ["*"],
      allowedProtocols: ["tel:"],
      allowedImagePrefixes: [],
      allowDataImages: false,
      linkBlockPolicy: "text-only",
      imageBlockPolicy: "text-only",
    },
  ],
  // After sanitize, so the <bdi> wrappers it adds are kept.
  rehypeBidiIsolate,
] as PluginList;

const REMARK_PLUGINS: PluginList = [
  ...Object.values(defaultRemarkPlugins),
  remarkHtmlAsText,
  remarkSoftBreaks,
] as PluginList;

function SafeLink({
  href,
  children,
}: ComponentProps<"a"> & { node?: unknown }) {
  const url = safeHref(href);
  if (!url) return <span>{children}</span>;
  return (
    <a
      href={url}
      // Isolated so a URL or phone number keeps its order inside Arabic text.
      dir="auto"
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="text-primary font-medium wrap-anywhere underline"
    >
      {children}
    </a>
  );
}

/** Images are never requested; the alt text stays as plain text. */
function NoImage({ alt }: ComponentProps<"img"> & { node?: unknown }) {
  return alt ? <span>{alt}</span> : null;
}

/** Streamdown's header cell is physically left-aligned; follow the text direction. */
function HeaderCell({
  node: _node,
  className,
  ...props
}: ComponentProps<"th"> & { node?: unknown }) {
  return (
    <th
      {...props}
      className={cn(
        "px-4 py-2 text-start text-sm font-semibold whitespace-nowrap",
        className,
      )}
    />
  );
}

const COMPONENTS: Components = { a: SafeLink, img: NoImage, th: HeaderCell };

// Code keeps copy/download (labels translated below). Table and diagram
// menus have many English-only labels and are not needed in a chat reply.
const CONTROLS: StreamdownProps["controls"] = {
  code: true,
  table: false,
  mermaid: false,
};

/**
 * The only way to render untrusted markdown (model replies, knowledge
 * content, customer text) in the web app. Direction is resolved per block.
 */
export function SafeMarkdown({
  children,
  className,
  streaming = false,
}: {
  children: string;
  className?: string;
  /** Live model output: hide half-typed syntax. Saved messages show every character. */
  streaming?: boolean;
}) {
  const { t } = useTranslation("common");
  const translations = useMemo(
    () => ({
      copyCode: t("copy"),
      copied: t("copied"),
      downloadFile: t("download"),
    }),
    [t],
  );

  return (
    <div
      dir="auto"
      className={cn(
        "typeset typeset-chat",
        // Bullets inside the bubble, and long points line up under their text.
        "[&_:is(ul,ol)]:list-outside [&_:is(ul,ol)]:ps-5 [&_li]:ps-0.5",
        className,
      )}
    >
      <Streamdown
        dir="auto"
        parseIncompleteMarkdown={streaming}
        controls={CONTROLS}
        translations={translations}
        rehypePlugins={REHYPE_PLUGINS}
        remarkPlugins={REMARK_PLUGINS}
        components={COMPONENTS}
      >
        {children}
      </Streamdown>
    </div>
  );
}
