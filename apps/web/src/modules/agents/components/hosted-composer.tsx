"use client";

import { useTranslation } from "@workspace/i18n";
import { cn } from "@workspace/ui";
import { Icons } from "@workspace/ui-web/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@workspace/ui-web/input-group";

import { BRAND_EDGE } from "../lib/hosted-page";
import { SCROLLBAR } from "./hosted-layout";

import type { Ref } from "react";

// Must match PUBLIC_MESSAGE_MAX_CHARS in packages/api chat/service.ts.
export const MAX_MESSAGE_CHARS = 4000;

/** The message box: the only outlined box on the page. */
export function HostedComposer({
  ref,
  text,
  isBusy,
  hasEnded,
  onTextChange,
  onSend,
}: {
  ref: Ref<HTMLTextAreaElement>;
  text: string;
  isBusy: boolean;
  /** The team closed the conversation: the next message opens it again. */
  hasEnded: boolean;
  onTextChange: (text: string) => void;
  onSend: () => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const isOverLimit = text.trim().length > MAX_MESSAGE_CHARS;

  return (
    <>
      <InputGroup className="min-h-13 rounded-xl">
        <InputGroupTextarea
          ref={ref}
          rows={1}
          // An empty box follows the page, so its hint does too.
          dir={text ? "auto" : undefined}
          className={cn(
            SCROLLBAR,
            "max-h-32 min-h-12.5 scroll-py-3.25 px-3.5 py-3.25 text-base leading-6 sm:text-sm sm:leading-6",
          )}
          aria-label={t("agents.hostedMessageLabel")}
          placeholder={t(
            hasEnded
              ? "agents.hostedContinuePlaceholder"
              : "agents.hostedMessagePlaceholder",
          )}
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
          onKeyDown={(event) => {
            // Enter also ends a word in some keyboards (IME): not a send.
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            )
              return;
            event.preventDefault();
            onSend();
          }}
          aria-invalid={isOverLimit || undefined}
          aria-describedby={isOverLimit ? "hosted-message-limit" : undefined}
        />
        <InputGroupAddon
          align="inline-end"
          className="self-end p-0.75 has-[>button]:me-0"
        >
          <InputGroupButton
            aria-label={t("agents.sendMessage")}
            variant="default"
            size="icon-sm"
            // Nothing to send yet: only the arrow, no grey block in the box.
            className={cn(
              BRAND_EDGE,
              "size-11 rounded-lg disabled:border-transparent disabled:not-has-data-[slot=spinner]:bg-transparent dark:disabled:border-transparent",
            )}
            disabled={!text.trim() || isBusy || isOverLimit}
            onClick={onSend}
          >
            <Icons.SendHorizontal
              aria-hidden
              className="size-4 rtl:-scale-x-100"
            />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {isOverLimit ? (
        <p
          id="hosted-message-limit"
          role="alert"
          className="text-destructive text-sm"
        >
          {t("agents.hostedMessageTooLong", {
            max: new Intl.NumberFormat(i18n.language, {
              numberingSystem: "latn",
            }).format(MAX_MESSAGE_CHARS),
          })}
        </p>
      ) : null}
    </>
  );
}
