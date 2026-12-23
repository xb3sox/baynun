"use client";

import { useActionState } from "react";

import { CHALLENGE_DIALECTS } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";

import { reviewChallengeReply } from "./actions";

import type { ReviewState } from "./actions";
import type { GetChallengeRepliesResponse } from "@workspace/api/schema";

type Reply = GetChallengeRepliesResponse["replies"][number];

const INITIAL: ReviewState = { status: "idle" };

/** One reply's review: dialect, wrong (not for refusals) and consent. */
export const ReviewForm = ({ reply }: { readonly reply: Reply }) => {
  const { t } = useTranslation(["admin", "marketing"]);
  const [state, action, isPending] = useActionState(
    reviewChallengeReply,
    INITIAL,
  );
  const id = `review-${reply.id}`;

  return (
    <form aria-busy={isPending} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="messageId" value={reply.id} />
      <label htmlFor={`${id}-dialect`} className="text-xs font-medium">
        {t("challenge.dialect")}
      </label>
      <select
        id={`${id}-dialect`}
        name="dialect"
        defaultValue={reply.dialect ?? "other"}
        className="border-input bg-background min-h-11 rounded-md border px-2 text-sm"
      >
        {CHALLENGE_DIALECTS.map((dialect) => (
          <option key={dialect} value={dialect}>
            {t(`marketing:challenge.dialects.${dialect}`)}
          </option>
        ))}
      </select>
      {reply.dialect ? null : (
        <p className="text-muted-foreground text-xs">
          {t("challenge.untagged")}
        </p>
      )}
      {reply.isRefusal ? null : (
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="isWrong"
            defaultChecked={reply.isWrong}
            className="size-4"
          />
          {t("challenge.wrong")}
        </label>
      )}
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="hasConsent"
          defaultChecked={reply.hasConsent}
          className="size-4"
        />
        {t("challenge.consent")}
      </label>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={isPending}>
          {t("challenge.save")}
        </Button>
        <span role="status" className="text-xs">
          {state.status === "saved" ? t("challenge.saved") : null}
          {state.status === "error" ? (
            <span className="text-destructive">{t("challenge.error")}</span>
          ) : null}
        </span>
      </div>
    </form>
  );
};
