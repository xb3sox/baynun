"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { useTranslation } from "@workspace/i18n";
import { Alert, AlertDescription } from "@workspace/ui-web/alert";
import { Button } from "@workspace/ui-web/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@workspace/ui-web/sheet";
import { Spinner } from "@workspace/ui-web/spinner";
import { Textarea } from "@workspace/ui-web/textarea";
import { toast } from "@workspace/ui-web/toast";

import { useApiErrorText } from "../hooks/use-api-error-text";
import { agentModelsQuery, answeringModel } from "../lib/agent-models";
import { toApiError } from "../lib/api-error";
import { LanguageField } from "./language-field";
import { ModelField } from "./model-field";
import { ReplyStyleField } from "./reply-style-field";

import type { AgentLanguage } from "../lib/create-flow";
import type { AgentReplyStyle, FlowAgent } from "../lib/flow-agent";

/** Inline "edit name / instructions / language" drawer for the preview step. */
export function AgentSettingsSheet({
  orgId,
  agent,
  language,
  onLanguageSaved,
  trigger,
}: {
  orgId: string;
  agent: FlowAgent;
  language: AgentLanguage;
  onLanguageSaved: (language: AgentLanguage) => void;
  /** The button that opens it, when the page needs its own words. */
  trigger?: React.ReactElement;
}) {
  const { t } = useTranslation("dashboard");
  const queryClient = useQueryClient();
  const errorText = useApiErrorText();
  const savedInstructions = agent.latestVersion?.systemPrompt ?? "";
  const savedReplyStyle: AgentReplyStyle =
    agent.latestVersion?.replyStyle ?? "mirror";
  // The draft's model (what a save edits) and the model of the version chat
  // answers with; they differ on a published agent until the next release.
  const storedModel = agent.latestVersion?.modelName;
  const liveModel = agent.activeModelName ?? storedModel;

  const [open, setOpen] = useState(false);
  const modelsQuery = useQuery({
    ...agentModelsQuery(orgId),
    enabled: open && !!orgId,
  });
  // The draft's effective model: the stored one, or the plan default when
  // the stored one is off the plan or catalog.
  const savedModel = modelsQuery.data
    ? answeringModel(storedModel, modelsQuery.data).model
    : "";
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const model = pickedModel ?? savedModel;
  const [name, setName] = useState(agent.agent.name);
  const [instructions, setInstructions] = useState(savedInstructions);
  const [nextLanguage, setNextLanguage] = useState(language);
  const [replyStyle, setReplyStyle] = useState(savedReplyStyle);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // What the form showed when it opened: only fields changed since then are
  // sent, so a rename that lands meanwhile (site title) is not reverted.
  const [snapshot, setSnapshot] = useState({
    name: agent.agent.name,
    instructions: savedInstructions,
    language,
    replyStyle: savedReplyStyle,
  });

  const reset = () => {
    setSnapshot({
      name: agent.agent.name,
      instructions: savedInstructions,
      language,
      replyStyle: savedReplyStyle,
    });
    setName(agent.agent.name);
    setInstructions(savedInstructions);
    setNextLanguage(language);
    setReplyStyle(savedReplyStyle);
    setPickedModel(null);
    setNameError(null);
    setSaveError(null);
  };

  const save = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError(t("agents.create.start.nameError"));
      return;
    }
    const body: Record<string, string> = {};
    if (trimmedName !== snapshot.name) body.name = trimmedName;
    const trimmedInstructions = instructions.trim();
    if (
      trimmedInstructions &&
      trimmedInstructions !== snapshot.instructions.trim()
    ) {
      body.systemPrompt = trimmedInstructions;
    }
    // The server switches instructions, refusal phrase and suggested
    // questions that are still at a default; edited ones are kept.
    if (nextLanguage !== snapshot.language) body.language = nextLanguage;
    if (replyStyle !== snapshot.replyStyle) body.replyStyle = replyStyle;
    // Compared with the stored model, so that saving also replaces a model
    // that is no longer offered (#1168).
    const isStoredReplaced =
      !!modelsQuery.data &&
      answeringModel(storedModel, modelsQuery.data).replaced;
    if (model && (model !== savedModel || isStoredReplaced)) {
      body.modelName = model;
    }

    if (Object.keys(body).length === 0) {
      setOpen(false);
      return;
    }

    setPending(true);
    setSaveError(null);
    try {
      const res = await fetch(
        `/api/organizations/${orgId}/agents/${agent.agent.id}`,
        {
          method: "PATCH",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) throw await toApiError(res);
      await queryClient.invalidateQueries({
        queryKey: ["agent", orgId, agent.agent.id],
      });
      // A language switch can reset the starter questions, and the Behaviour
      // tab reads the instructions for their variables.
      await queryClient.invalidateQueries({
        queryKey: ["agent-behaviour", orgId, agent.agent.id],
      });
      await queryClient.invalidateQueries({ queryKey: ["agents", orgId] });
      if (body.language) onLanguageSaved(nextLanguage);
      toast.add({ title: t("agents.create.settings.saved"), type: "success" });
      setOpen(false);
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) reset();
        setOpen(next);
      }}
    >
      {trigger ? (
        <SheetTrigger render={trigger} />
      ) : (
        <SheetTrigger render={<Button variant="outline" size="sm" />}>
          <Icons.Settings2 />
          {t("agents.create.settings.open")}
        </SheetTrigger>
      )}
      <SheetContent size="md">
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) void save();
          }}
        >
          <SheetHeader>
            <SheetTitle>{t("agents.create.settings.title")}</SheetTitle>
            <SheetDescription>{t("agents.review.setup")}</SheetDescription>
          </SheetHeader>
          <SheetBody>
            <Field data-invalid={!!nameError}>
              <FieldLabel htmlFor="agent-settings-name">
                {t("agents.nameLabel")}
              </FieldLabel>
              <Input
                id="agent-settings-name"
                dir="auto"
                maxLength={100}
                value={name}
                aria-invalid={!!nameError}
                aria-describedby={
                  nameError ? "agent-settings-name-error" : undefined
                }
                onChange={(event) => {
                  setName(event.target.value);
                  if (nameError) setNameError(null);
                }}
              />
              {nameError && (
                <FieldError id="agent-settings-name-error">
                  {nameError}
                </FieldError>
              )}
            </Field>
            <Field>
              <FieldLabel htmlFor="agent-settings-instructions">
                {t("agents.create.settings.instructionsLabel")}
              </FieldLabel>
              <Textarea
                id="agent-settings-instructions"
                dir="auto"
                rows={8}
                maxLength={10_000}
                value={instructions}
                aria-describedby="agent-settings-instructions-hint"
                onChange={(event) => setInstructions(event.target.value)}
              />
              <FieldDescription id="agent-settings-instructions-hint">
                {t("agents.create.settings.instructionsHint")}
                {instructions.includes("{company_name}") && (
                  <>
                    {" "}
                    <code dir="ltr">{"{{company_name}}"}</code>{" "}
                    {t("agents.behaviour.variables.builtin")}
                  </>
                )}
              </FieldDescription>
            </Field>
            <LanguageField
              idPrefix="agent-settings"
              value={nextLanguage}
              onChange={setNextLanguage}
              hint={t("agents.create.settings.languageHint")}
            />
            <ReplyStyleField
              idPrefix="agent-settings"
              value={replyStyle}
              onChange={setReplyStyle}
            />
            <ModelField
              idPrefix="agent-settings"
              catalog={modelsQuery.data}
              hasError={modelsQuery.isError}
              liveModel={liveModel}
              draftModel={storedModel}
              isPublished={!!agent.agent.currentReleaseId}
              value={model}
              onChange={setPickedModel}
            />
            {saveError && (
              <Alert variant="destructive">
                <Icons.TriangleAlert />
                <AlertDescription>{saveError}</AlertDescription>
              </Alert>
            )}
          </SheetBody>
          <SheetFooter className="border-t">
            <Button type="submit" disabled={pending}>
              {pending && <Spinner aria-hidden />}
              {pending
                ? t("agents.create.settings.saving")
                : t("agents.create.settings.save")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
