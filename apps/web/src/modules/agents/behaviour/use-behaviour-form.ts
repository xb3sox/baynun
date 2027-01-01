"use client";

import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { toast } from "@workspace/ui-web/toast";

import { useUnsavedSection } from "~/modules/common/forms/unsaved";

import { agentModelsQuery, answeringModel } from "../lib/agent-models";
import { buildStarterPromptsPatch, STARTER_PROMPTS_MAX } from "./behaviour";
import { useBehaviourErrorText } from "./use-behaviour-error-text";
import { useSaveBehaviour } from "./use-save-behaviour";

export interface PromptRow {
  readonly id: number;
  readonly text: string;
}

interface SavedTexts {
  readonly instructions: string;
  readonly modelName: string | undefined;
  readonly prompts: readonly string[];
}

interface Edits {
  readonly instructions?: string;
  readonly prompts?: readonly PromptRow[];
}

export const INSTRUCTIONS_ID = "behaviour-instructions";

/**
 * The two typed parts of the page, the instructions and the starter
 * questions: one Save, one request. It keeps only what the person changed,
 * over what is stored.
 */
export function useBehaviourForm({
  orgId,
  agentId,
  saved,
}: {
  orgId: string;
  agentId: string;
  saved: SavedTexts;
}) {
  const errorText = useBehaviourErrorText();
  const models = useQuery(agentModelsQuery(orgId)).data;
  const [edits, setEdits] = useState<Edits>({});
  const [isEmpty, setIsEmpty] = useState(false);
  const [promptsError, setPromptsError] = useState<
    "tooMany" | "tooLong" | null
  >(null);
  const isSaving = useRef(false);
  // Saved rows go by their place, so new ones start after the last place.
  const nextId = useRef(STARTER_PROMPTS_MAX);
  const mutation = useSaveBehaviour({ orgId, agentId });

  const instructions = edits.instructions ?? saved.instructions;
  const prompts =
    edits.prompts ?? saved.prompts.map((text, id) => ({ id, text }));
  const isNewText = instructions.trim() !== saved.instructions.trim();
  const promptsPatch = buildStarterPromptsPatch(
    saved.prompts,
    prompts.map((row) => row.text),
  );

  const save = async (): Promise<boolean> => {
    if (isSaving.current) return false;
    if (isNewText && !instructions.trim()) {
      setIsEmpty(true);
      document.getElementById(INSTRUCTIONS_ID)?.focus();
      return false;
    }
    if (!promptsPatch.ok) {
      setPromptsError(promptsPatch.error);
      return false;
    }
    isSaving.current = true;
    const answering = models && answeringModel(saved.modelName, models);
    try {
      await mutation.mutateAsync({
        ...(isNewText && {
          systemPrompt: instructions.trim(),
          // A new version also stores the model that really answers (#1168).
          ...(answering?.replaced && { modelName: answering.model }),
        }),
        ...(promptsPatch.patch && { suggestedPrompts: promptsPatch.patch }),
      });
      // What was typed while it saved stays.
      setEdits((current) => ({
        ...(current.instructions !== edits.instructions && {
          instructions: current.instructions,
        }),
        ...(current.prompts !== edits.prompts && { prompts: current.prompts }),
      }));
      return true;
    } catch (error) {
      toast.add({ title: errorText(error), type: "error" });
      return false;
    } finally {
      isSaving.current = false;
    }
  };

  useUnsavedSection("behaviour", {
    isDirty: isNewText || !promptsPatch.ok || promptsPatch.patch !== null,
    save,
    reset: () => {
      setEdits({});
      setIsEmpty(false);
      setPromptsError(null);
    },
  });

  return {
    instructions,
    isEmpty,
    changeInstructions: (text: string) => {
      setEdits((current) => ({ ...current, instructions: text }));
      setIsEmpty(false);
    },
    prompts,
    promptsError,
    changePrompts: (rows: readonly PromptRow[]) => {
      setEdits((current) => ({ ...current, prompts: rows }));
      setPromptsError(null);
    },
    newPrompt: (): PromptRow => ({ id: nextId.current++, text: "" }),
  };
}
