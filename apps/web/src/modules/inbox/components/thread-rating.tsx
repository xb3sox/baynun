"use client";

import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@workspace/ui-web/dialog";
import { Field, FieldDescription, FieldLabel } from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Spinner } from "@workspace/ui-web/spinner";
import { toast } from "@workspace/ui-web/toast";

import {
  EVAL_OUTCOMES,
  saveConversationAsCase,
} from "~/modules/agents/evals/lib/evals-api";
import { useApiErrorText } from "~/modules/agents/hooks/use-api-error-text";

import { useInboxMutations } from "../lib/use-inbox-mutations";

import type { ConversationSummary } from "../lib/types";
import type { EvalOutcome } from "~/modules/agents/evals/lib/evals-api";

/**
 * Issue #611: the workspace marks how the AI handled the conversation (good
 * or bad), next to the customer's own CSAT; admins save a rated
 * conversation as a test case for the agent.
 */
export function ThreadRating({
  organizationId,
  conversation,
  canManage,
}: {
  organizationId: string;
  conversation: Pick<
    ConversationSummary,
    "id" | "agentId" | "ownerRating" | "csatRating"
  >;
  canManage: boolean;
}) {
  const { t } = useTranslation("dashboard");
  const { rateConversation } = useInboxMutations(organizationId);
  const [saving, setSaving] = useState(false);
  const rated = conversation.ownerRating ?? conversation.csatRating;

  const rate = (rating: "up" | "down") =>
    rateConversation.mutate({
      organizationId,
      conversationId: conversation.id,
      // Pressing the current mark again clears it.
      ownerRating: conversation.ownerRating === rating ? null : rating,
    });

  return (
    <div
      role="group"
      aria-label={t("inbox.rating.label")}
      className="flex flex-wrap items-center gap-1"
    >
      <Button
        size="icon-sm"
        variant={conversation.ownerRating === "up" ? "secondary" : "ghost"}
        aria-label={t("inbox.rating.good")}
        aria-pressed={conversation.ownerRating === "up"}
        disabled={rateConversation.isPending}
        onClick={() => rate("up")}
      >
        <Icons.ThumbsUp aria-hidden />
      </Button>
      <Button
        size="icon-sm"
        variant={conversation.ownerRating === "down" ? "secondary" : "ghost"}
        aria-label={t("inbox.rating.bad")}
        aria-pressed={conversation.ownerRating === "down"}
        disabled={rateConversation.isPending}
        onClick={() => rate("down")}
      >
        <Icons.ThumbsDown aria-hidden />
      </Button>
      {conversation.csatRating ? (
        <span className="text-muted-foreground text-xs">
          {t(
            conversation.csatRating === "up"
              ? "inbox.rating.csatUp"
              : "inbox.rating.csatDown",
          )}
        </span>
      ) : null}
      {canManage && rated ? (
        <Button size="sm" variant="ghost" onClick={() => setSaving(true)}>
          <Icons.CheckSquare aria-hidden />
          {t("inbox.rating.saveCase")}
        </Button>
      ) : null}
      {saving ? (
        <SaveCaseDialog
          organizationId={organizationId}
          agentId={conversation.agentId}
          conversationId={conversation.id}
          onClose={() => setSaving(false)}
        />
      ) : null}
    </div>
  );
}

function SaveCaseDialog({
  organizationId,
  agentId,
  conversationId,
  onClose,
}: {
  organizationId: string;
  agentId: string;
  conversationId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const errorText = useApiErrorText();
  const [expectedOutcome, setExpectedOutcome] =
    useState<EvalOutcome>("answered");
  const [expectedAnswer, setExpectedAnswer] = useState("");
  const save = useMutation({
    mutationFn: () =>
      saveConversationAsCase(organizationId, agentId, {
        conversationId,
        expectedOutcome,
        expectedAnswer: expectedOutcome === "answered" ? expectedAnswer : "",
      }),
    onSuccess: () => {
      toast.add({ title: t("inbox.rating.saved"), type: "success" });
      onClose();
    },
  });
  const outcomeItems = EVAL_OUTCOMES.map((outcome) => ({
    value: outcome,
    label: t(`agents.evals.outcomes.${outcome}`),
  }));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("inbox.rating.saveTitle")}</DialogTitle>
          <DialogDescription>
            {t("inbox.rating.saveDescription")}
          </DialogDescription>
        </DialogHeader>
        <form
          id="save-eval-case-form"
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending) save.mutate();
          }}
        >
          <Field>
            <FieldLabel htmlFor="eval-case-outcome">
              {t("inbox.rating.outcomeLabel")}
            </FieldLabel>
            <Select
              items={outcomeItems}
              value={expectedOutcome}
              onValueChange={(next) => {
                const outcome = EVAL_OUTCOMES.find((item) => item === next);
                if (outcome) setExpectedOutcome(outcome);
              }}
            >
              <SelectTrigger id="eval-case-outcome" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {outcomeItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {expectedOutcome === "answered" && (
            <Field>
              <FieldLabel htmlFor="eval-case-answer">
                {t("agents.evals.form.answerLabel")}
              </FieldLabel>
              <Input
                id="eval-case-answer"
                dir="auto"
                maxLength={300}
                value={expectedAnswer}
                placeholder={t("agents.evals.form.answerPlaceholder")}
                onChange={(event) => setExpectedAnswer(event.target.value)}
              />
              <FieldDescription>
                {t("agents.evals.form.answerHint")}
              </FieldDescription>
            </Field>
          )}
          {save.isError && (
            <Alert variant="destructive">
              <Icons.TriangleAlert />
              <AlertDescription>{errorText(save.error)}</AlertDescription>
            </Alert>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            {t("agents.evals.form.cancel")}
          </Button>
          <Button
            type="submit"
            form="save-eval-case-form"
            disabled={save.isPending}
          >
            {save.isPending && <Spinner aria-hidden />}
            {t("inbox.rating.saveSubmit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
