"use client";

import { useState, useTransition } from "react";

import { CHALLENGE_DIALECTS } from "@workspace/api/schema";
import { useTranslation } from "@workspace/i18n";
import { Button } from "@workspace/ui-web/button";
import { Checkbox } from "@workspace/ui-web/checkbox";
import { Field, FieldLabel } from "@workspace/ui-web/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { SheetBody, SheetFooter } from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";

import { reviewChallengeReply } from "./actions";

import type { GetChallengeRepliesResponse } from "@workspace/api/schema";

type Reply = GetChallengeRepliesResponse["replies"][number];

/** One reply's review: dialect, wrong (not for refusals) and consent. */
export const ReviewForm = ({
  reply,
  onNext,
}: {
  readonly reply: Reply;
  readonly onNext: (() => void) | null;
}) => {
  const { t } = useTranslation(["admin", "marketing"]);
  const [dialect, setDialect] = useState<string>(reply.dialect ?? "other");
  const [isWrong, setIsWrong] = useState(reply.isWrong);
  const [hasConsent, setHasConsent] = useState(reply.hasConsent);
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");
  const [isPending, startTransition] = useTransition();
  const id = `review-${reply.id}`;
  const dialects = CHALLENGE_DIALECTS.map((value) => ({
    value,
    label: t(`marketing:challenge.dialects.${value}`),
  }));

  const save = (then: (() => void) | null) => {
    const data = new FormData();
    data.set("messageId", reply.id);
    data.set("dialect", dialect);
    if (isWrong) data.set("isWrong", "on");
    if (hasConsent) data.set("hasConsent", "on");
    setStatus("idle");
    startTransition(async () => {
      try {
        const result = await reviewChallengeReply({ status: "idle" }, data);
        setStatus(result.status);
        if (result.status === "saved") then?.();
      } catch {
        setStatus("error");
      }
    });
  };
  const changed =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setStatus("idle");
    };

  return (
    <>
      <SheetBody aria-busy={isPending}>
        <section className="flex flex-col gap-1">
          <h3 className="text-muted-foreground">
            {t("challenge.columns.question")}
          </h3>
          <p dir="auto" className="text-start whitespace-pre-wrap">
            {reply.question ?? "-"}
          </p>
        </section>
        <section className="flex flex-col gap-1">
          <h3 className="text-muted-foreground">
            {t("challenge.columns.reply")}
            {reply.isRefusal && ` · ${t("challenge.refusal")}`}
          </h3>
          <p dir="auto" className="text-start whitespace-pre-wrap">
            {reply.reply}
          </p>
        </section>
        <Field>
          <FieldLabel htmlFor={`${id}-dialect`}>
            {t("challenge.dialect")}
          </FieldLabel>
          <Select
            items={dialects}
            value={dialect}
            onValueChange={(value) => {
              if (value) changed(setDialect)(value);
            }}
          >
            <SelectTrigger id={`${id}-dialect`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {dialects.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {reply.dialect ? null : (
            <p className="text-muted-foreground text-[0.8125rem]">
              {t("challenge.untagged")}
            </p>
          )}
        </Field>
        <div className="flex flex-col">
          {reply.isRefusal ? null : (
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <Checkbox
                checked={isWrong}
                onCheckedChange={changed(setIsWrong)}
              />
              {t("challenge.wrong")}
            </label>
          )}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
            <Checkbox
              checked={hasConsent}
              onCheckedChange={changed(setHasConsent)}
            />
            {t("challenge.consent")}
          </label>
        </div>
      </SheetBody>
      <SheetFooter className="sm:flex-row-reverse sm:items-center">
        <Button type="button" disabled={isPending} onClick={() => save(null)}>
          {isPending ? <Spinner /> : null}
          {t("challenge.save")}
        </Button>
        {onNext && (
          <Button
            type="button"
            variant="outline"
            disabled={isPending}
            onClick={() => save(onNext)}
          >
            {t("challenge.saveNext")}
          </Button>
        )}
        <span role="status" className="text-center sm:me-auto">
          {status === "saved" ? t("challenge.saved") : null}
          {status === "error" ? (
            <span className="text-destructive">{t("challenge.error")}</span>
          ) : null}
        </span>
      </SheetFooter>
    </>
  );
};
