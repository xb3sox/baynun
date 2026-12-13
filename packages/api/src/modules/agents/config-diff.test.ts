import { describe, expect, it } from "vitest";

import { diffAgentConfigs } from "./config-diff";

import type { agentVersion } from "@workspace/db/schema";

/**
 * Pure config diff between two agent versions, ported from the legacy app
 * (`tests/unit/agent-diff.test.ts`, issue #78) onto `agent_version` rows.
 * Laws: identity, version number, author and timestamps are never diffs;
 * null / undefined / "" are all "unset"; JSON key order never registers.
 */

type AgentVersionRow = typeof agentVersion.$inferSelect;

const baseVersion = (
  overrides: Partial<AgentVersionRow> = {},
): AgentVersionRow => ({
  id: "v1",
  agentId: "a1",
  versionNumber: 3,
  systemPrompt: "أجب بلطف",
  modelProvider: "openai",
  modelName: "gpt-4o-mini",
  temperature: 0.4,
  maxTokens: 1000,
  refusalPhrase: "لا أعرف",
  replyStyle: "mirror",
  procedures: [],
  flows: [],
  createdBy: "u1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

describe("diffAgentConfigs", () => {
  it("identical configs give an empty diff", () => {
    expect(diffAgentConfigs(baseVersion(), baseVersion())).toEqual([]);
  });

  it("identity, version number, author and timestamps are never diffs", () => {
    const b = baseVersion({
      id: "v2",
      agentId: "a2",
      versionNumber: 99,
      createdBy: "u2",
      createdAt: new Date("2030-01-01T00:00:00.000Z"),
    });
    expect(diffAgentConfigs(baseVersion(), b)).toEqual([]);
  });

  it("changed fields surface with from/to values, in display order", () => {
    const a = baseVersion({ temperature: 0.7, systemPrompt: "قديم" });
    const b = baseVersion({ temperature: 0.2, systemPrompt: "جديد" });
    const diffs = diffAgentConfigs(a, b);
    expect(diffs.map((d) => d.field)).toEqual(["systemPrompt", "temperature"]);
    expect(diffs[0]).toMatchObject({
      field: "systemPrompt",
      from: "قديم",
      to: "جديد",
    });
    expect(diffs[1]).toMatchObject({
      field: "temperature",
      from: 0.7,
      to: 0.2,
    });
  });

  it("procedures are part of the version (issue #476)", () => {
    const procedure = {
      id: "p1",
      name: "إرجاع",
      trigger: "يريد العميل إرجاع منتج",
      steps: [{ instruction: "اطلب رقم الطلب" }],
    };
    const a = baseVersion({ procedures: [procedure] });
    expect(
      diffAgentConfigs(a, baseVersion({ procedures: [procedure] })),
    ).toEqual([]);
    const b = baseVersion({
      procedures: [{ ...procedure, steps: [{ instruction: "تحقق من الطلب" }] }],
    });
    expect(diffAgentConfigs(a, b).map((d) => d.field)).toEqual(["procedures"]);
  });

  it('null, undefined and "" all compare as unset (equal)', () => {
    const a = { ...baseVersion(), refusalPhrase: "" };
    const b = { ...baseVersion(), refusalPhrase: undefined };
    expect(diffAgentConfigs(a, b)).toEqual([]);
    // ...but a set value vs unset is a diff.
    expect(
      diffAgentConfigs(baseVersion(), {
        ...baseVersion(),
        refusalPhrase: null,
      }),
    ).toHaveLength(1);
  });

  it("object key order never registers as a change; nested changes do", () => {
    const a = {
      ...baseVersion(),
      branding: { color: "#0ea5e9", position: "end" },
    };
    const b = {
      ...baseVersion(),
      branding: { position: "end", color: "#0ea5e9" },
    };
    expect(diffAgentConfigs(a, b, ["branding"])).toEqual([]);
    const c = {
      ...baseVersion(),
      branding: { position: "start", color: "#0ea5e9" },
    };
    expect(diffAgentConfigs(a, c, ["branding"]).map((d) => d.field)).toEqual([
      "branding",
    ]);
  });

  it("missing snapshot keys degrade to unset, not crashes", () => {
    const { systemPrompt: _drop, ...partial } = baseVersion();
    const diffs = diffAgentConfigs(baseVersion(), partial);
    expect(diffs).toEqual([
      { field: "systemPrompt", from: "أجب بلطف", to: undefined },
    ]);
  });
});
