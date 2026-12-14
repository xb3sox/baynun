// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole, roles } from "@workspace/auth";

import { ApiError } from "../../lib/api-error";
import { ActionsView } from "./actions-view";

import type { ActionInvocation, AgentAction } from "../lib/actions-api";
import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const state = vi.hoisted(() => ({
  role: "member",
  actionsError: null as Error | null,
  secretsError: null as Error | null,
  secretsEnabled: [] as boolean[],
  secretsRefetch: vi.fn<() => void>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: { role: state.role },
    isMemberLoading: false,
  }),
}));
// The real role table, without the auth client's runtime config.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: {
      checkRolePermission: ({
        permissions,
        role,
      }: {
        permissions: Record<string, string[]>;
        role: keyof typeof roles;
      }) => roles[role].authorize(permissions).success,
    },
  },
}));
vi.mock("../../hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: unknown) =>
    error instanceof Error ? `error:${error.message}` : "error",
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        inbox: { conversation: (id: string) => `/inbox/${id}` },
      }),
    },
  },
}));

const ACTION: AgentAction = {
  id: "tool_1",
  name: "check_order",
  displayName: "Check order",
  description: "Looks up an order",
  kind: "http_action",
  riskLevel: "mutation",
  requiresApproval: true,
  enabled: true,
  inputSchema: { properties: {} },
  config: {
    kind: "http_action",
    method: "POST",
    urlTemplate: "https://api.example.com/orders",
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

const CALL: ActionInvocation = {
  id: "inv_1",
  toolId: "tool_1",
  conversationId: null,
  status: "pending_approval",
  riskLevel: "mutation",
  inputArgs: {},
  outputResult: null,
  errorMessage: null,
  durationMs: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
  useMutation: () => ({ mutate: () => undefined, isPending: false }),
  useQuery: ({
    queryKey,
    enabled,
  }: {
    queryKey: readonly string[];
    enabled?: boolean;
  }) => {
    const settled = { isPending: false, isError: false, error: null };
    if (queryKey[0] === "agent-actions") {
      return state.actionsError
        ? {
            isPending: false,
            isError: true,
            error: state.actionsError,
            refetch: () => undefined,
          }
        : { ...settled, data: [ACTION] };
    }
    if (queryKey[0] === "agent-action-calls") {
      return { ...settled, data: [CALL] };
    }
    if (queryKey[0] === "agent-web-search") {
      return {
        ...settled,
        data: {
          enabled: true,
          domains: ["example.com"],
          available: true,
          quota: { used: 3, limit: 50 },
        },
      };
    }
    state.secretsEnabled.push(enabled !== false);
    if (enabled === false) {
      return { isPending: true, isError: false, error: null, data: undefined };
    }
    return state.secretsError
      ? {
          isPending: false,
          isError: true,
          error: state.secretsError,
          refetch: state.secretsRefetch,
        }
      : { ...settled, data: [] };
  },
}));

const render = (role: string) => {
  state.role = role;
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<ActionsView agentId="agent_1" />);
  const controls = [...host.querySelectorAll("button")].map(
    (button) =>
      button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
  );
  return { text: host.textContent ?? "", controls, host };
};

beforeEach(() => {
  state.actionsError = null;
  state.secretsError = null;
  state.secretsEnabled = [];
  state.secretsRefetch.mockReset();
});

describe("ActionsView permissions", () => {
  it.each([MemberRole.MEMBER, MemberRole.ADMIN])(
    "shows a %s the actions read-only, without mutating controls",
    (role) => {
      const { text, controls, host } = render(role);
      expect(text).toContain("Check order");
      expect(text).toContain("agents.actions.readOnly");
      expect(text).toContain("agents.actions.state.on");
      expect(host.querySelector('[role="switch"]')).toBeNull();
      expect(controls).not.toContain("agents.actions.new");
      expect(controls).not.toContain("agents.actions.test.open");
      expect(controls).not.toContain("agents.actions.delete.label");
      expect(controls).not.toContain("agents.actions.calls.approve");
      expect(controls).not.toContain("agents.actions.calls.reject");
      // The pending call is still listed.
      expect(text).toContain("agents.actions.status.pending_approval");
    },
  );

  it("does not ask for the vault without agent:tools and says why", () => {
    const { text } = render(MemberRole.MEMBER);
    expect(state.secretsEnabled.every((enabled) => !enabled)).toBe(true);
    expect(text).toContain("agents.actions.secrets.forbidden");
    expect(text).not.toContain("agents.actions.secrets.empty");
  });

  it("shows an owner every control", () => {
    const { text, controls, host } = render(MemberRole.OWNER);
    expect(text).not.toContain("agents.actions.readOnly");
    expect(host.querySelector('[role="switch"]')).not.toBeNull();
    expect(controls).toContain("agents.actions.new");
    expect(controls).toContain("agents.actions.test.open");
    expect(controls).toContain("agents.actions.delete.label");
    expect(controls).toContain("agents.actions.calls.approve");
    expect(controls).toContain("agents.actions.calls.reject");
    expect(text).toContain("agents.actions.secrets.empty");
  });

  it("shows a permission message, not 'no keys', when the vault says 403", () => {
    state.secretsError = new ApiError(403, "error.forbidden", "Forbidden");
    const { text } = render(MemberRole.OWNER);
    expect(text).toContain("agents.actions.secrets.forbidden");
    expect(text).not.toContain("agents.actions.secrets.empty");
  });

  it("shows other vault failures as errors, not as 'no keys'", () => {
    state.secretsError = new ApiError(500, undefined, "boom");
    const { text } = render(MemberRole.OWNER);
    expect(text).toContain("error:boom");
    expect(text).not.toContain("agents.actions.secrets.empty");
    expect(text).not.toContain("agents.actions.secrets.forbidden");
  });

  it("says why the API keys did not load and retries them (#128)", () => {
    state.role = MemberRole.OWNER;
    state.secretsError = new ApiError(500, undefined, "boom");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(<ActionsView agentId="agent_1" />));

    const alert = [...host.querySelectorAll('[role="alert"]')].find((node) =>
      node.textContent?.includes("agents.actions.secrets.loadError"),
    );
    expect(alert?.textContent).toContain("error:boom");
    const retry = alert?.querySelector("button");
    expect(retry?.textContent).toBe("agents.retry");
    act(() => retry?.click());
    expect(state.secretsRefetch).toHaveBeenCalledOnce();

    act(() => root.unmount());
    host.remove();
  });

  it("says why the actions did not load and offers a retry (#128)", () => {
    state.actionsError = new ApiError(500, undefined, "boom");
    const { text, controls, host } = render(MemberRole.OWNER);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("agents.actions.loadError");
    expect(alert?.textContent).toContain("error:boom");
    expect(controls).toEqual(["agents.retry"]);
    expect(text).not.toContain("Check order");
  });
});
