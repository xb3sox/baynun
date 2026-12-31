"use client";

import { useTranslation } from "@workspace/i18n";

import {
  FLOW_BUTTONS_MAX,
  FLOW_BUTTON_LABEL_MAX_LENGTH,
  FLOW_KEYWORD_MAX_LENGTH,
  FLOW_KEYWORDS_MAX,
  FLOW_NAME_MAX_LENGTH,
  FLOW_NODES_MAX,
  FLOW_TEXT_MAX_LENGTH,
  FLOW_TRIGGER_LABEL_MAX_LENGTH,
  FLOW_VALUE_MAX_LENGTH,
  FLOWS_MAX,
} from "./flows";

import type { FlowListProblem, FlowProblemCode } from "./flows";

/** The limit each problem message names. */
const PROBLEM_MAX: Partial<Record<FlowProblemCode | FlowListProblem, number>> =
  {
    nameTooLong: FLOW_NAME_MAX_LENGTH,
    tooManyKeywords: FLOW_KEYWORDS_MAX,
    keywordTooLong: FLOW_KEYWORD_MAX_LENGTH,
    labelTooLong: FLOW_TRIGGER_LABEL_MAX_LENGTH,
    tooManyNodes: FLOW_NODES_MAX,
    textTooLong: FLOW_TEXT_MAX_LENGTH,
    tooManyButtons: FLOW_BUTTONS_MAX,
    buttonLabelTooLong: FLOW_BUTTON_LABEL_MAX_LENGTH,
    valueTooLong: FLOW_VALUE_MAX_LENGTH,
    tooMany: FLOWS_MAX,
  };

export function useFlowProblemText() {
  const { t } = useTranslation("dashboard");
  return (code: FlowProblemCode | FlowListProblem) =>
    t(`agents.flows.problems.${code}`, { max: PROBLEM_MAX[code] });
}
