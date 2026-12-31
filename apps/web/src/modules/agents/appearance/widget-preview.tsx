"use client";

import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { useMediaQuery } from "@workspace/ui-web";
import { Icons } from "@workspace/ui-web/icons";
import { Segmented } from "@workspace/ui-web/segmented";

import { STRINGS, toLang } from "../../../../widget/src/i18n";
import { widgetColors } from "./appearance";

import type { Lang } from "../../../../widget/src/i18n";
import type { AppearanceDraft } from "./appearance";

const PAGE_LANGUAGES = ["ar", "en"] as const satisfies readonly Lang[];
/** The first is shown as asked; the others as the buttons they are. */
const QUESTIONS = 4;
/** The widget's own font: the site's system one, never the dashboard's. */
const FONT =
  'system-ui, -apple-system, "Segoe UI", Tahoma, "Geeza Pro", "Noto Sans Arabic", Roboto, Arial, sans-serif';

interface WidgetPreviewProps {
  /** The language of the page the widget is shown on. */
  readonly page: Lang;
  readonly onPageChange: (page: Lang) => void;
  /** Null while the business has not chosen one. */
  readonly color: string | null;
  readonly theme: AppearanceDraft["theme"];
  readonly position: AppearanceDraft["position"];
  /** A picture that loads; empty for none. */
  readonly logo: string;
  readonly onLogoError: () => void;
  readonly showBadge: boolean;
  readonly agentName: string;
  readonly questions: readonly string[];
}

/** Starts on a page in the language of the dashboard. */
export function usePreviewPage() {
  const { i18n } = useTranslation("dashboard");
  return useState<Lang>(() => toLang(i18n.language) ?? "ar");
}

/**
 * The widget as customers will see it, in its own sizes and colours
 * (apps/web/widget/src/styles.css). A picture: nothing in it works.
 */
export function WidgetPreview(props: WidgetPreviewProps) {
  const { t } = useTranslation("dashboard");
  const { page, onPageChange } = props;

  return (
    // Whole but smaller on a phone, where it stays in view: see PREVIEW_COLUMN.
    <figure className="flex min-w-0 flex-col gap-3">
      <figcaption className="sr-only">
        {t("agents.appearance.previewText")}
      </figcaption>
      <WidgetPicture {...props} />
      <Segmented
        label={t("agents.appearance.previewPageLabel")}
        value={page}
        onChange={onPageChange}
        className="self-center"
        options={PAGE_LANGUAGES.map((language) => ({
          value: language,
          label: t(`agents.appearance.previewPage.${language}`),
        }))}
      />
    </figure>
  );
}

function WidgetPicture({
  color,
  theme,
  position,
  logo,
  onLogoError,
  showBadge,
  agentName,
  questions,
  page,
}: WidgetPreviewProps) {
  const { t } = useTranslation("dashboard");
  const isDeviceDark = useMediaQuery("(prefers-color-scheme: dark)");
  const isDark = theme === "dark" || (theme === "auto" && isDeviceDark);
  const strings = STRINGS[page];
  const [asked = t(`agents.appearance.previewMessage.${page}`), ...others] =
    questions
      .map((question) => question.trim())
      .filter(Boolean)
      .slice(0, QUESTIONS);
  const brand = "border border-(--edge) bg-(--p) text-(--op)";

  return (
    <div
      aria-hidden
      data-testid="widget-preview"
      data-theme={isDark ? "dark" : "light"}
      dir={page === "ar" ? "rtl" : "ltr"}
      lang={page}
      style={{
        ...widgetColors(color, isDark),
        fontFamily: FONT,
        lineHeight: page === "ar" ? 1.75 : 1.6,
      }}
      className={cn(
        "bg-muted flex flex-col gap-3 rounded-xl p-4 text-[15px] text-(--fg) select-none max-lg:[zoom:0.85]",
        // The start side: the widget changes sides on an Arabic page.
        position === "bottom-left" ? "items-start" : "items-end",
      )}
    >
      <div className="flex h-110 w-full max-w-95 flex-col overflow-hidden rounded-[16px] border border-(--bd) bg-(--bg) shadow-lg max-lg:h-auto">
        <div className="flex h-14 shrink-0 items-center border-b border-(--bd) ps-4 pe-[3px]">
          {logo ? (
            // The customer's own address; the widget loads it the same way.
            // oxlint-disable-next-line nextjs/no-img-element
            <img
              src={logo}
              alt=""
              referrerPolicy="no-referrer"
              onError={onLogoError}
              className="me-3 size-8 shrink-0 rounded-[10px] bg-(--ai) object-cover"
            />
          ) : (
            <span
              className={cn(
                "me-3 grid size-8 shrink-0 place-items-center rounded-[10px]",
                brand,
              )}
            >
              <ChatMark className="size-4" />
            </span>
          )}
          <span dir="auto" className="truncate text-[16px] font-semibold">
            {agentName}
          </span>
          <span className="ms-2 me-auto shrink-0 rounded-[12px] bg-(--ai) px-2 text-[13px] leading-6 font-medium text-(--mfg)">
            {strings.sub}
          </span>
          <span className="grid size-11 shrink-0 place-items-center">
            <Icons.X className="size-4.5" />
          </span>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
          <span className="max-w-[85%] self-start rounded-[16px] rounded-ss-[4px] bg-(--ai) px-3.5 py-2">
            {strings.greeting}
          </span>
          {others.length > 0 && (
            <span className="flex flex-wrap gap-2 max-lg:hidden">
              {others.map((question) => (
                <span
                  key={question}
                  dir="auto"
                  className="min-h-9 rounded-[22px] border border-(--pe) px-3.5 py-1.5 text-[14px] font-medium"
                >
                  {question}
                </span>
              ))}
            </span>
          )}
          <span
            dir="auto"
            className={cn(
              "max-w-[85%] self-end rounded-[16px] rounded-se-[4px] px-3.5 py-2 wrap-anywhere",
              brand,
            )}
          >
            {asked}
          </span>
        </div>
        <div className={cn("shrink-0 px-4", !showBadge && "pb-4")}>
          <span className="flex items-center gap-1 rounded-[12px] border border-(--in) p-[3px]">
            <span className="flex-1 truncate px-3 text-[16px] text-(--mfg)">
              {strings.placeholder}
            </span>
            {/* Nothing typed: the widget shows only the arrow then. */}
            <span className="grid size-11 shrink-0 place-items-center text-(--mfg)">
              <Icons.SendHorizontal className="size-4 rtl:-scale-x-100" />
            </span>
          </span>
        </div>
        {showBadge && (
          <span className="flex min-h-11 shrink-0 items-center justify-end gap-1.5 px-4 text-[13px] text-(--mfg)">
            <svg
              viewBox="10 10 80 80"
              fill="currentColor"
              className="size-3 shrink-0"
            >
              <path d={BAYNUN_MARK} />
            </svg>
            {strings.powered}
          </span>
        )}
      </div>
      <span
        className={cn(
          "grid size-14 shrink-0 place-items-center rounded-full shadow-lg",
          brand,
        )}
      >
        <ChatMark className="size-6" />
      </span>
    </div>
  );
}

function ChatMark({ className }: { readonly className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinejoin="round"
      className={className}
    >
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />
    </svg>
  );
}

/** The mark in the widget's foot (MARK_PATH in widget/src/index.ts). */
const BAYNUN_MARK =
  "M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13ZM85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z";
