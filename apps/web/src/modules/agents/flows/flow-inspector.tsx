"use client";

import { useTranslation } from "@workspace/i18n";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@workspace/ui-web/select";
import { Textarea } from "@workspace/ui-web/textarea";

import {
  exitTarget,
  FLOW_ANSWER_KINDS,
  FLOW_BUTTON_LABEL_MAX_LENGTH,
  FLOW_BUTTONS_MAX,
  FLOW_OPERATORS,
  FLOW_TEXT_MAX_LENGTH,
  FLOW_VALUE_MAX_LENGTH,
  makeFlowId,
  nodeExits,
} from "./flows";

import type { FlowCanvasStep } from "./flow-canvas";
import type { FlowDraft, FlowNode, FlowOperator } from "./flows";

const ID = "flow-inspector";
const NONE = "__none__";
/** Lead fields a question can fill (see packages/api chat/flow-turn.ts). */
const LEAD_FIELDS = "name, email, phone";
const VARIABLE_MAX_LENGTH = 32;

export interface FlowTool {
  id: string;
  name: string;
}

/**
 * Edits the selected step: its fields and where each exit leads. The
 * "Then go to" lists are the keyboard alternative to drawing edges.
 */
export function FlowInspector({
  flow,
  node,
  tools,
  readOnly,
  problems,
  describe,
  onChange,
  onExit,
  onDelete,
}: {
  flow: FlowDraft;
  node: FlowNode;
  /** The agent's enabled actions. */
  tools: FlowTool[];
  readOnly: boolean;
  /** Translated problems of this step. */
  problems: string[];
  describe: (node: FlowNode) => FlowCanvasStep;
  onChange: (node: FlowNode) => void;
  onExit: (exit: string, target: string | null) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation("dashboard");
  const step = describe(node);
  const errorId = `${ID}-${node.id}-problems`;
  const invalid = problems.length > 0;
  const targets = flow.nodes
    .filter((other) => other.type !== "start" && other.id !== node.id)
    .map((other) => {
      const described = describe(other);
      return {
        value: other.id,
        label: described.summary
          ? `${described.title}: ${clip(described.summary)}`
          : described.title,
      };
    });
  const targetItems = [
    { value: NONE, label: t("agents.flows.inspector.noTarget") },
    ...targets,
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{step.title}</h3>
        {node.type !== "start" && !readOnly && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            onClick={onDelete}
          >
            <Icons.Trash aria-hidden />
            {t("agents.flows.inspector.deleteStep")}
          </Button>
        )}
      </div>

      {invalid && (
        <ul id={errorId} className="flex flex-col gap-1">
          {problems.map((problem) => (
            <li key={problem}>
              <FieldError>{problem}</FieldError>
            </li>
          ))}
        </ul>
      )}

      {node.type === "start" && (
        <p className="text-muted-foreground text-sm">
          {t("agents.flows.inspector.startHint")}
        </p>
      )}
      {node.type === "ai" && (
        <p className="text-muted-foreground text-sm">
          {t("agents.flows.inspector.aiHint")}
        </p>
      )}

      {(node.type === "message" ||
        node.type === "buttons" ||
        node.type === "question") && (
        <TextField
          id={`${ID}-text`}
          label={t("agents.flows.inspector.textLabel")}
          hint={t("agents.flows.inspector.textHint", {
            example: "{{name}}",
          })}
          value={node.data.text}
          readOnly={readOnly}
          invalid={invalid}
          errorId={errorId}
          onChange={(text) => onChange(withText(node, text))}
        />
      )}

      {node.type === "buttons" && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">
            {t("agents.flows.inspector.buttonsLegend")}
          </legend>
          <ol className="flex flex-col gap-2">
            {node.data.buttons.map((button, index) => {
              const number = index + 1;
              return (
                <li key={button.id} className="flex items-center gap-1">
                  <Input
                    dir="auto"
                    value={button.label}
                    maxLength={FLOW_BUTTON_LABEL_MAX_LENGTH}
                    readOnly={readOnly}
                    aria-label={t("agents.flows.inspector.buttonText", {
                      number,
                    })}
                    onChange={(event) =>
                      onChange({
                        ...node,
                        data: {
                          ...node.data,
                          buttons: node.data.buttons.map((b) =>
                            b.id === button.id
                              ? { ...b, label: event.target.value }
                              : b,
                          ),
                        },
                      })
                    }
                  />
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={node.data.buttons.length <= 1}
                      aria-label={t("agents.flows.inspector.removeButton", {
                        number,
                      })}
                      onClick={() =>
                        onChange({
                          ...node,
                          data: {
                            ...node.data,
                            buttons: node.data.buttons.filter(
                              (b) => b.id !== button.id,
                            ),
                          },
                        })
                      }
                    >
                      <Icons.Trash aria-hidden />
                    </Button>
                  )}
                </li>
              );
            })}
          </ol>
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              disabled={node.data.buttons.length >= FLOW_BUTTONS_MAX}
              onClick={() =>
                onChange({
                  ...node,
                  data: {
                    ...node.data,
                    buttons: [
                      ...node.data.buttons,
                      { id: makeFlowId("btn"), label: "" },
                    ],
                  },
                })
              }
            >
              <Icons.Plus aria-hidden />
              {t("agents.flows.inspector.addButton")}
            </Button>
          )}
          <FieldDescription>
            {t("agents.flows.inspector.buttonsHint", {
              max: FLOW_BUTTONS_MAX,
              length: FLOW_BUTTON_LABEL_MAX_LENGTH,
            })}
          </FieldDescription>
        </fieldset>
      )}

      {node.type === "question" && (
        <>
          <VariableField
            id={`${ID}-variable`}
            label={t("agents.flows.inspector.variableLabel")}
            hint={t("agents.flows.inspector.variableHint", {
              fields: LEAD_FIELDS,
            })}
            value={node.data.variable}
            readOnly={readOnly}
            onChange={(variable) =>
              onChange({ ...node, data: { ...node.data, variable } })
            }
          />
          <OptionSelect
            label={t("agents.flows.inspector.validationLabel")}
            value={node.data.validation}
            disabled={readOnly}
            items={FLOW_ANSWER_KINDS.map((kind) => ({
              value: kind,
              label: t(`agents.flows.inspector.validations.${kind}`),
            }))}
            onChange={(value) => {
              const validation = FLOW_ANSWER_KINDS.find((k) => k === value);
              if (validation) {
                onChange({ ...node, data: { ...node.data, validation } });
              }
            }}
          />
          <TextField
            id={`${ID}-retry`}
            label={t("agents.flows.inspector.retryLabel")}
            hint={t("agents.flows.inspector.retryHint")}
            value={node.data.retryText ?? ""}
            readOnly={readOnly}
            onChange={(retryText) =>
              onChange({ ...node, data: { ...node.data, retryText } })
            }
          />
        </>
      )}

      {node.type === "condition" && (
        <>
          <VariableField
            id={`${ID}-variable`}
            label={t("agents.flows.inspector.conditionVariable")}
            value={node.data.variable}
            readOnly={readOnly}
            onChange={(variable) =>
              onChange({ ...node, data: { ...node.data, variable } })
            }
          />
          <OptionSelect
            label={t("agents.flows.inspector.operatorLabel")}
            value={node.data.operator}
            disabled={readOnly}
            items={FLOW_OPERATORS.map((operator) => ({
              value: operator,
              label: t(`agents.flows.inspector.operators.${operator}`),
            }))}
            onChange={(value) => {
              const operator = FLOW_OPERATORS.find((o) => o === value);
              if (operator) {
                onChange({ ...node, data: { ...node.data, operator } });
              }
            }}
          />
          {comparesValue(node.data.operator) && (
            <Field>
              <FieldLabel htmlFor={`${ID}-value`}>
                {t("agents.flows.inspector.valueLabel")}
              </FieldLabel>
              <Input
                id={`${ID}-value`}
                dir="auto"
                maxLength={FLOW_VALUE_MAX_LENGTH}
                value={node.data.value ?? ""}
                readOnly={readOnly}
                onChange={(event) =>
                  onChange({
                    ...node,
                    data: { ...node.data, value: event.target.value },
                  })
                }
              />
            </Field>
          )}
        </>
      )}

      {node.type === "http" && (
        <>
          {tools.length === 0 && (
            <p className="text-muted-foreground text-sm">
              {t("agents.flows.inspector.noTools")}
            </p>
          )}
          <OptionSelect
            label={t("agents.flows.inspector.toolLabel")}
            value={node.data.toolId ?? NONE}
            disabled={readOnly}
            items={[
              { value: NONE, label: t("agents.flows.inspector.noTool") },
              ...tools.map((tool) => ({ value: tool.id, label: tool.name })),
              // A saved action that is now off or deleted still shows.
              ...(node.data.toolId &&
              !tools.some((tool) => tool.id === node.data.toolId)
                ? [
                    {
                      value: node.data.toolId,
                      label: t("agents.flows.inspector.toolUnavailable"),
                    },
                  ]
                : []),
            ]}
            onChange={(value) =>
              onChange({
                ...node,
                data: { ...node.data, toolId: value === NONE ? null : value },
              })
            }
          />
          <p className="text-muted-foreground text-xs">
            {t("agents.flows.inspector.toolHint")}
          </p>
          <VariableField
            id={`${ID}-save-as`}
            label={t("agents.flows.inspector.saveAsLabel")}
            hint={t("agents.flows.inspector.saveAsHint", {
              example: `${node.data.saveAs || "order"}_status`,
            })}
            value={node.data.saveAs ?? ""}
            readOnly={readOnly}
            onChange={(saveAs) =>
              onChange({ ...node, data: { ...node.data, saveAs } })
            }
          />
        </>
      )}

      {(node.type === "handoff" || node.type === "end") && (
        <TextField
          id={`${ID}-text`}
          label={
            node.type === "handoff"
              ? t("agents.flows.inspector.handoffText")
              : t("agents.flows.inspector.endText")
          }
          hint={t("agents.flows.inspector.optionalHint")}
          value={node.data.text ?? ""}
          readOnly={readOnly}
          onChange={(text) => onChange(withText(node, text))}
        />
      )}

      {nodeExits(node).length > 0 && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-sm font-medium">
            {t("agents.flows.inspector.exitsLegend")}
          </legend>
          {step.exits.map((exit) => (
            <OptionSelect
              key={exit.id}
              label={exit.label}
              value={exitTarget(flow, node.id, exit.id) ?? NONE}
              disabled={readOnly}
              items={targetItems}
              onChange={(value) =>
                onExit(exit.id, value === NONE ? null : value)
              }
            />
          ))}
        </fieldset>
      )}
    </div>
  );
}

function TextField({
  id,
  label,
  hint,
  value,
  readOnly,
  invalid = false,
  errorId,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  readOnly: boolean;
  invalid?: boolean;
  errorId?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Textarea
        id={id}
        dir="auto"
        rows={3}
        maxLength={FLOW_TEXT_MAX_LENGTH}
        value={value}
        readOnly={readOnly}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      <FieldDescription>{hint}</FieldDescription>
    </Field>
  );
}

function VariableField({
  id,
  label,
  hint,
  value,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        dir="ltr"
        className="font-mono"
        maxLength={VARIABLE_MAX_LENGTH}
        autoComplete="off"
        spellCheck={false}
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange(event.target.value)}
      />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  );
}

/** A labelled Select over plain string values. */
export function OptionSelect({
  label,
  value,
  items,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  items: Array<{ value: string; label: string }>;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <Select
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (typeof next === "string") onChange(next);
        }}
      >
        <SelectTrigger className="w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start">
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <bdi dir="auto">{item.label}</bdi>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The node with its message text replaced (steps without one stay). */
function withText(node: FlowNode, text: string): FlowNode {
  switch (node.type) {
    case "message":
      return { ...node, data: { ...node.data, text } };
    case "buttons":
      return { ...node, data: { ...node.data, text } };
    case "question":
      return { ...node, data: { ...node.data, text } };
    case "handoff":
      return { ...node, data: { text } };
    case "end":
      return { ...node, data: { text } };
    default:
      return node;
  }
}

function comparesValue(operator: FlowOperator): boolean {
  return operator !== "is_set" && operator !== "is_not_set";
}

function clip(text: string): string {
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}
