/**
 * Inbox automation (issue #479): the shapes of rule conditions, rule and
 * macro actions, and the rule and macro bodies the API accepts. Rules and
 * macros share one action list, so a macro does by hand what a rule does on
 * its own.
 */
import * as z from "zod";

import {
  automationEventTypeEnum,
  conversationChannelEnum,
  conversationPriorityEnum,
} from "@workspace/db/schema";

import type {
  AutomationAction,
  AutomationCondition,
} from "@workspace/db/schema";

const refId = z.string().trim().min(1).max(128);

export const MAX_CONDITIONS = 10;
export const MAX_ACTIONS = 10;

export const automationConditionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("channel"),
    channels: z
      .array(z.enum(conversationChannelEnum.enumValues))
      .min(1)
      .max(conversationChannelEnum.enumValues.length),
  }),
  z.object({
    type: z.literal("label"),
    labelIds: z.array(refId).min(1).max(20),
  }),
  z.object({
    type: z.literal("priority"),
    priorities: z
      .array(z.enum(conversationPriorityEnum.enumValues))
      .min(1)
      .max(conversationPriorityEnum.enumValues.length),
  }),
  z.object({
    type: z.literal("text_contains"),
    values: z.array(z.string().trim().min(1).max(100)).min(1).max(20),
  }),
  z.object({
    type: z.literal("business_hours"),
    within: z.boolean(),
  }),
]) satisfies z.ZodType<AutomationCondition>;

export const automationActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign_team"), teamId: refId }),
  z.object({ type: z.literal("assign_user"), userId: refId }),
  z.object({ type: z.literal("add_label"), labelId: refId }),
  z.object({
    type: z.literal("set_priority"),
    priority: z.enum(conversationPriorityEnum.enumValues),
  }),
  z.object({ type: z.literal("send_canned_reply"), cannedResponseId: refId }),
  z.object({ type: z.literal("resolve") }),
  z.object({ type: z.literal("handoff") }),
]) satisfies z.ZodType<AutomationAction>;

const name = z.string().trim().min(1).max(100);
const conditions = z.array(automationConditionSchema).max(MAX_CONDITIONS);
const actions = z.array(automationActionSchema).min(1).max(MAX_ACTIONS);

export const createRuleSchema = z.object({
  name,
  event: z.enum(automationEventTypeEnum.enumValues),
  conditions: conditions.default([]),
  actions,
  enabled: z.boolean().default(true),
});

export const updateRuleSchema = z
  .object({
    name: name.optional(),
    event: z.enum(automationEventTypeEnum.enumValues).optional(),
    conditions: conditions.optional(),
    actions: actions.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: "Nothing to update",
  });

export const createMacroSchema = z.object({ name, actions });

export const updateMacroSchema = z
  .object({ name: name.optional(), actions: actions.optional() })
  .refine((v) => v.name !== undefined || v.actions !== undefined, {
    message: "Nothing to update",
  });

export const runMacroSchema = z.object({ conversationId: refId });

export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;
export type CreateMacroInput = z.infer<typeof createMacroSchema>;
export type UpdateMacroInput = z.infer<typeof updateMacroSchema>;
