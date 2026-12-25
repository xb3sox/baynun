import { describe, expect, it } from "vitest";

import {
  AGENT_TEMPLATE_IDS,
  AGENT_TEMPLATE_LANGUAGES,
  AGENT_TEMPLATES,
  AGENT_TONES,
  agentTemplateVariants,
  composeAgentTemplate,
  DEFAULT_AGENT_TEMPLATE,
  DEFAULT_AGENT_TONE,
  isAgentTemplateId,
  isAgentTone,
} from "../agent-templates";

const ARABIC = /[؀-ۿ]/;

describe("agent templates", () => {
  it("has unique ids and covers the Saudi SMB set", () => {
    expect(new Set(AGENT_TEMPLATE_IDS).size).toBe(AGENT_TEMPLATES.length);
    for (const id of [
      "general",
      "clinic",
      "restaurant",
      "store",
      "real-estate",
      "services",
    ]) {
      expect(isAgentTemplateId(id)).toBe(true);
    }
    expect(isAgentTemplateId(DEFAULT_AGENT_TEMPLATE)).toBe(true);
    expect(isAgentTone(DEFAULT_AGENT_TONE)).toBe(true);
    expect(isAgentTemplateId("nope")).toBe(false);
    expect(isAgentTone("loud")).toBe(false);
  });

  it("is complete in Arabic and English", () => {
    for (const template of AGENT_TEMPLATES) {
      for (const language of AGENT_TEMPLATE_LANGUAGES) {
        expect(template.name[language].trim()).not.toBe("");
        expect(template.tagline[language].trim()).not.toBe("");
        expect(template.instructions[language].trim()).not.toBe("");
        expect(template.questions[language].length).toBeGreaterThan(0);
      }
      // Arabic copy is Arabic; English copy has no Arabic script.
      expect(template.name.ar).toMatch(ARABIC);
      expect(template.instructions.ar).toMatch(ARABIC);
      expect(template.questions.ar.every((q) => ARABIC.test(q))).toBe(true);
      expect(template.instructions.en).not.toMatch(ARABIC);
      expect(template.questions.en.some((q) => ARABIC.test(q))).toBe(false);
      // Same number of questions in both languages, so a switch maps 1:1.
      expect(template.questions.ar.length).toBe(template.questions.en.length);
    }
  });

  it("stays within the agents API limits", () => {
    for (const template of AGENT_TEMPLATES) {
      for (const language of AGENT_TEMPLATE_LANGUAGES) {
        // createAgentSchema: name <= 100 (the card title is a name hint).
        expect(template.name[language].length).toBeLessThanOrEqual(100);
        for (const tone of AGENT_TONES) {
          const composed = composeAgentTemplate(template.id, tone, language);
          expect(composed.systemPrompt.length).toBeLessThanOrEqual(10_000);
          expect(composed.suggestedPrompts.length).toBeLessThanOrEqual(6);
          for (const question of composed.suggestedPrompts) {
            expect(question.trim().length).toBeGreaterThan(0);
            expect(question.length).toBeLessThanOrEqual(160);
          }
        }
      }
    }
  });

  it("composes instructions from the template, tone and language", () => {
    const friendly = composeAgentTemplate("clinic", "friendly", "ar");
    const formal = composeAgentTemplate("clinic", "formal", "ar");
    expect(friendly.systemPrompt).toContain("وكيل الاستقبال");
    expect(friendly.systemPrompt).not.toBe(formal.systemPrompt);
    expect(friendly.suggestedPrompts).toEqual(formal.suggestedPrompts);
    expect(friendly.systemPrompt).toContain("{{company_name}}");

    const english = composeAgentTemplate("clinic", "friendly", "en");
    expect(english.systemPrompt).toMatch(/^You are the reception agent/);
    expect(english.systemPrompt).toContain("Never give a diagnosis");
  });

  it("returns a copy of the questions", () => {
    const first = composeAgentTemplate("store", "friendly", "en");
    first.suggestedPrompts.push("mutated");
    expect(
      composeAgentTemplate("store", "friendly", "en").suggestedPrompts,
    ).not.toContain("mutated");
  });

  it("lists one distinct variant per template and tone", () => {
    const variants = agentTemplateVariants();
    expect(variants).toHaveLength(AGENT_TEMPLATES.length * AGENT_TONES.length);
    const prompts = variants.flatMap((v) => [
      v.ar.systemPrompt,
      v.en.systemPrompt,
    ]);
    expect(new Set(prompts).size).toBe(prompts.length);
  });
});
