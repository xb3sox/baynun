// @vitest-environment jsdom
/**
 * Issue #1140: the menu closes after a click and forgets the running request,
 * so on a slow connection a teammate could open it again and send twice.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
} from "@workspace/ui-web/dropdown-menu";
import { toast } from "@workspace/ui-web/toast";

import { CommandPalette } from "~/modules/common/layout/dashboard/palette/command-palette";

import { automation } from "../lib/automation-api";
import { MacroMenu } from "./macro-menu";

import type { Root } from "react-dom/client";

const ORG = "org-1";
const MACRO = "Say thanks";
const route = { conversationId: "conv-1" };

vi.mock("../../../../env.client", () => ({ default: {} }));
// A server action: the command palette's language switch calls it.
vi.mock("~/modules/common/i18n/actions", () => ({
  setLocaleCookie: () => undefined,
}));
vi.mock("next/navigation", () => ({
  useParams: () => route,
  usePathname: () => "/en/dashboard/org",
  useRouter: () => ({ push: () => undefined }),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  isKey: () => false,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/records/use-workspace-lookups", () => ({
  useAgents: () => ({ agents: [], isPending: false }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

const find = (role: string, text: string) =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"]`)].find((item) =>
    item.textContent?.includes(text),
  );

const click = (element: HTMLElement | undefined) =>
  act(async () => element?.click());

describe("running a macro on a slow connection (issue #1140)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let client: QueryClient;
  let answer: () => void;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Reflect.set(Element.prototype, "scrollIntoView", () => undefined);
    vi.mocked(toast.add).mockReset();
    fetchMock.mockReset();
    // Every run stays open until `answer`.
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve(
              Response.json({
                status: "succeeded",
                results: [],
                conversation: {},
              }),
            );
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    route.conversationId = "conv-1";
    client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity } },
    });
    client.setQueryData(automation.queries.macros(ORG).queryKey, {
      macros: [
        {
          id: "macro-1",
          name: MACRO,
          actions: [],
          createdAt: "",
          updatedAt: "",
        },
      ],
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const show = (isMenuOpen: boolean) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <CommandPalette menu={[]} organization={{ id: ORG, slug: "org" }} />
          <DropdownMenu open={isMenuOpen}>
            <DropdownMenuContent>
              <MacroMenu
                organizationId={ORG}
                conversationId={route.conversationId}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </QueryClientProvider>,
      ),
    );

  const runFromMenu = async () => {
    await show(true);
    await click(find("menuitem", "automation.macros.run"));
    await click(find("menuitem", MACRO));
    await show(false);
  };
  const runFromPalette = async () => {
    await click(
      host.querySelector<HTMLElement>("[aria-keyshortcuts]") ?? undefined,
    );
    const item = find("option", MACRO);
    expect(item).toBeDefined();
    await click(item);
    await act(async () =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    );
  };

  it("starts it once, however the menu or the palette is opened again", async () => {
    await show(false);
    await runFromMenu();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await runFromMenu();
    await runFromPalette();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("runs again once the first run is done", async () => {
    await show(false);
    await runFromMenu();
    await act(async () => answer());
    await vi.waitFor(() => expect(toast.add).toHaveBeenCalledTimes(1));

    await runFromMenu();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still runs on another conversation meanwhile", async () => {
    await show(false);
    await runFromMenu();
    route.conversationId = "conv-2";
    await show(false);
    await runFromPalette();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
