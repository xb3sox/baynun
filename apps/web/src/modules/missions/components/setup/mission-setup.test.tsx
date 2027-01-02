// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MissionSetup } from "./mission-setup";

import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", dir: () => "ltr" },
  }),
}));
const { addToast, push } = vi.hoisted(() => ({
  addToast: vi.fn<(input: { title: string; type: string }) => void>(),
  push: vi.fn<(href: string) => void>(),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: addToast } }));
vi.mock("~/lib/auth/client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));
vi.mock("next/navigation", () => {
  const router = { push, replace: push, prefetch: () => undefined };
  return { useRouter: () => router, useParams: () => ({ locale: "en" }) };
});

const SEGMENTS = [
  { id: "seg-1", name: "Renewals", updatedAt: "2026-12-01T00:00:00Z" },
  { id: "seg-2", name: "Quiet", updatedAt: "2026-12-01T00:00:00Z" },
];

const json = (body: unknown, status = 200) => Response.json(body, { status });

const button = (text: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (item) => (item.ariaLabel ?? item.textContent) === text,
  );
  if (!found) throw new Error(`No button "${text}"`);
  return found;
};
const click = (element: HTMLElement) =>
  act(async () => {
    element.click();
  });

const field = (name: string) => {
  const found = document.getElementById(`mission-${name}`);
  if (!found) throw new Error(`No field "${name}"`);
  return found;
};

const heading = (step: string) => `missions.steps.${step}.title`;

/** A new mission: five questions, and nothing sent before Start. */
describe("New mission", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let created: unknown[];
  let segments: typeof SEGMENTS;
  let answerCreate: () => Response | Promise<Response>;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    addToast.mockReset();
    push.mockReset();
    created = [];
    segments = SEGMENTS;
    answerCreate = () => json({ mission: { id: "mis-1" } }, 201);
    Element.prototype.scrollIntoView = () => undefined;
    vi.stubGlobal(
      "matchMedia",
      (
        media: string,
      ): Pick<MediaQueryList, "matches" | "media"> &
        Record<"addEventListener" | "removeEventListener", () => void> => ({
        matches: true,
        media,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    );
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(
          input instanceof Request ? input : new URL(input, "http://localhost"),
          init,
        );
        const { pathname } = new URL(request.url);
        if (request.method === "POST") {
          created.push(await request.json());
          return answerCreate();
        }
        if (pathname.endsWith("/segments")) return json({ segments });
        if (pathname.endsWith("/telegram/bots")) {
          return json({
            bots: [
              {
                id: "bot-1",
                botId: "1",
                botUsername: "store",
                status: "active",
              },
              {
                id: "bot-2",
                botId: "2",
                botUsername: "off",
                status: "disabled",
              },
            ],
          });
        }
        if (pathname.endsWith("/templates")) return json({ templates: [] });
        if (pathname.endsWith("/connections")) return json({ connections: [] });
        return json({
          contacts: [{ id: "p1" }, { id: "p2" }],
          nextCursor: null,
        });
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = (segmentId: string | null = "seg-1") =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MissionSetup
            organizationId="org-1"
            organizationSlug="acme"
            segmentId={segmentId}
          />
        </QueryClientProvider>,
      ),
    );

  const goOn = () => click(button("missions.steps.continue"));
  const edit = (step: string) =>
    click(button(`missions.steps.edit: missions.steps.${step}.label`));
  const type = (name: string, value: string) =>
    act(async () => {
      const input = field(name);
      Object.getOwnPropertyDescriptor(
        input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const openStep = () =>
    host.querySelector("[aria-current=step]")?.textContent ?? "";

  const answerGoal = async () => {
    await type("goal", "The customer books a renewal call");
    await type("name", "Renewal follow-up");
    await goOn();
  };
  const answerMessage = async () => {
    const radio = [...host.querySelectorAll<HTMLElement>("[role=radio]")][1];
    if (!radio) throw new Error("No channels");
    await click(radio);
    await type("message", "Can we call tomorrow?");
    await goOn();
  };
  const toReview = async () => {
    await render();
    await answerGoal();
    await goOn();
    await answerMessage();
    await goOn();
    expect(openStep()).toContain(heading("review"));
  };

  it("asks for every required field, one step at a time", async () => {
    await render(null);
    await goOn();
    expect(openStep()).toContain("missions.formErrors.goal");
    expect(openStep()).toContain("missions.formErrors.name");
    // Only what was asked so far.
    expect(host.textContent).not.toContain("missions.formErrors.segmentId");
    await vi.waitFor(() => expect(document.activeElement).toBe(field("goal")));

    await answerGoal();
    await goOn();
    expect(openStep()).toContain("missions.formErrors.segmentId");
    expect(created).toEqual([]);
  });

  it("says what is missing when no number is connected", async () => {
    await render();
    await answerGoal();
    await goOn();
    await goOn();
    expect(openStep()).toContain("missions.fields.noNumbers");
    expect(openStep()).toContain("missions.formErrors.connectionId");
    const link = host.querySelector("#mission-connectionId");
    expect(link?.getAttribute("href")).toContain("/settings/channels");
    expect(link?.getAttribute("target")).toBe("_blank");
  });

  it("takes the segment named in the address, and only one of the workspace's own", async () => {
    await render("seg-2");
    await answerGoal();
    expect(field("segmentId").textContent).toContain("Quiet");
    await act(async () => root.unmount());

    root = createRoot(host);
    await render("someone-elses");
    await answerGoal();
    expect(field("segmentId").textContent).toContain(
      "missions.fields.segmentPlaceholder",
    );
  });

  it("keeps every answer after going back, and shows all of them at the end", async () => {
    await toReview();
    const page = host.textContent;
    for (const answer of [
      "The customer books a renewal call",
      "Renewal follow-up",
      "Renewals",
      "@store",
      "Can we call tomorrow?",
      "missions.approval.ai_drafts",
      "missions.review.exclusions",
      "missions.review.stop",
    ]) {
      expect(page).toContain(answer);
    }

    await edit("message");
    expect(field("message")).toHaveProperty("value", "Can we call tomorrow?");
    await type("message", "Can we call on Monday?");
    // Nothing else changed, so nothing else is asked again.
    await goOn();
    expect(openStep()).toContain(heading("review"));
    expect(host.textContent).toContain("Can we call on Monday?");
    expect(created).toEqual([]);
  });

  it("forgets the sender when the channel changes, and says so", async () => {
    await toReview();
    await edit("message");
    const [whatsapp] = host.querySelectorAll<HTMLElement>("[role=radio]");
    await click(whatsapp!);
    await goOn();
    expect(openStep()).toContain("missions.formErrors.connectionId");
  });

  it("sends nothing on Enter, and starts one mission on two quick clicks", async () => {
    await toReview();
    await act(async () =>
      host
        .querySelector("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(created).toEqual([]);

    await act(async () => {
      const start = button("missions.start");
      start.click();
      start.click();
    });
    await vi.waitFor(() =>
      expect(push).toHaveBeenCalledWith(
        "/en/dashboard/acme/missions/mis-1",
        undefined,
      ),
    );
    expect(created).toEqual([
      expect.objectContaining({
        channel: "telegram",
        channelId: "bot-1",
        segmentId: "seg-1",
        message: "Can we call tomorrow?",
        approval: "ai_drafts",
        maxAttempts: 3,
      }),
    ]);
    expect(addToast).toHaveBeenCalledWith({
      title: "missions.started",
      type: "success",
    });
  });

  it("opens the step that can put a refused start right", async () => {
    answerCreate = () =>
      json(
        { code: "mission.channel_disabled", message: "The bot is disabled" },
        409,
      );
    await toReview();
    await click(button("missions.start"));
    await vi.waitFor(() => expect(openStep()).toContain(heading("message")));
    expect(openStep()).toContain("missions.errors.");
    expect(push).not.toHaveBeenCalled();
    // The answers are still there.
    expect(field("message")).toHaveProperty("value", "Can we call tomorrow?");
  });

  it("says a missing AI model beside the start, which can be tried again", async () => {
    answerCreate = () =>
      json({ code: "mission.ai_unavailable", message: "No model" }, 503);
    await toReview();
    await click(button("missions.start"));
    await vi.waitFor(() =>
      expect(openStep()).toContain("missions.errors.aiUnavailable"),
    );
    answerCreate = () => json({ mission: { id: "mis-1" } }, 201);
    await click(button("missions.start"));
    await vi.waitFor(() => expect(push).toHaveBeenCalled());
    expect(created).toHaveLength(2);
  });

  it("holds the start when the segment changed since it was read", async () => {
    await toReview();
    expect(button("missions.start").disabled).toBe(false);
    segments = [{ ...SEGMENTS[0]!, updatedAt: "2026-12-30T00:00:00Z" }];
    await act(async () => {
      await client.invalidateQueries();
    });
    await vi.waitFor(() =>
      expect(openStep()).toContain("missions.review.outdated"),
    );
    expect(button("missions.start").disabled).toBe(true);

    // Looked at again, it may start.
    await edit("who");
    await goOn();
    expect(button("missions.start").disabled).toBe(false);
    expect(created).toEqual([]);
  });
});
