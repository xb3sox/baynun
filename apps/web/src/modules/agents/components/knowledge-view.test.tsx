// @vitest-environment jsdom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole } from "@workspace/auth";
import { getTranslation } from "@workspace/i18n/server";

import { createQueryClient } from "~/lib/query/utils";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { KnowledgeNotices } from "./knowledge-notices";
import { KnowledgeView } from "./knowledge-view";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { UploadItem } from "../lib/upload-queue";
import type { Root } from "react-dom/client";

/** The whole page: real English copy, the real role table, a fake server. */

const state = vi.hoisted((): { t?: unknown; role: string } => ({ role: "" }));
const toast = vi.hoisted(() => vi.fn<(toast: { title: string }) => void>());

// Opening sheets and menus in jsdom runs past the defaults on a busy runner.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () => window.location.pathname,
    useParams: () => ({ locale: "en" }),
    useRouter: () => ({ push: () => undefined, replace: () => undefined }),
    // Next.js follows the browser's own history.
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (onChange) => {
            window.addEventListener("popstate", onChange);
            return () => window.removeEventListener("popstate", onChange);
          },
          () => window.location.search,
        ),
      ),
  };
});
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: "en" } }),
}));
vi.mock("~/lib/auth/client", async () => {
  const { roles } = await import("@workspace/auth");
  return {
    authClient: {
      useSession: () => ({ data: null }),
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
  };
});
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
    activeMember: { role: state.role },
    isMemberLoading: false,
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toast } }));

const PAGE = "/en/dashboard/acme/agents/agent-1/knowledge";
const API = "/api/organizations/org-1/agents/agent-1";
const DAY = "2026-12-14T00:00:00.000Z";

const source = (
  id: string,
  name: string,
  more: Partial<KnowledgeSource> = {},
): KnowledgeSource => ({
  id,
  name,
  type: "text",
  status: "ready",
  totalChunks: 3,
  totalTokens: 100,
  createdAt: DAY,
  updatedAt: DAY,
  metadata: null,
  ...more,
});
const flag = (sourceId: string, kind: string, other?: [string, string]) => ({
  sourceId,
  status: kind,
  flags: [
    {
      kind,
      reason: "x",
      fix: "y",
      ...(other && { relatedSource: { id: other[0], name: other[1] } }),
    },
  ],
});
const question = (index: number) => ({
  id: `i-${index}`,
  sampleQuestion: `Question ${index}?`,
  occurrenceCount: 100 - index,
  lastSeenAt: DAY,
});

let root: Root;
let host: HTMLDivElement;
let requests: string[];
/** What the server holds and answers. */
let server: {
  sources: KnowledgeSource[];
  /** In place of the sources: a failure, or an answer that takes its time. */
  answersSources?: () => Response | Promise<Response>;
  health: Response | { sources: unknown[] };
  inquiries: unknown[];
  refusesDelete: boolean;
  /** The pairs of the Q&A set "q", as last sent to it. */
  savedPairs: unknown;
};

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  state.t = t;
  state.role = MemberRole.OWNER;
  toast.mockReset();
  requests = [];
  server = {
    sources: [],
    health: { sources: [] },
    inquiries: [],
    refusesDelete: false,
    savedPairs: undefined,
  };
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", PAGE);
  for (const how of ["pushState", "replaceState"] as const) {
    const change = window.history[how].bind(window.history);
    vi.spyOn(window.history, how).mockImplementation((...args) => {
      change(...args);
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  }
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    // A wide screen with a mouse.
    matches: query.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, search } = new URL(
        input instanceof Request ? input.url : input,
        "http://localhost",
      );
      const request = `${init?.method ?? "GET"} ${pathname}`;
      requests.push(request + search);
      if (request.startsWith(`DELETE ${API}/sources/`)) {
        if (server.refusesDelete) {
          return Response.json({ code: "error.conflict" }, { status: 409 });
        }
        server.sources = server.sources.filter(
          ({ id }) => !pathname.endsWith(`/${id}`),
        );
        return Response.json({ deleted: true });
      }
      switch (request) {
        case `GET ${API}/sources`:
          return (
            server.answersSources?.() ??
            Response.json({ sources: server.sources })
          );
        case `GET ${API}/sources/health`:
          return server.health instanceof Response
            ? server.health.clone()
            : Response.json(server.health);
        case `GET ${API}/inquiries`:
          return Response.json({ inquiries: server.inquiries });
        case `GET ${API}/sources/q/qa`:
          return Response.json({
            pairs: [{ question: "Do you ship?", answer: "Yes." }],
          });
        case `POST ${API}/sources/q/resync`:
          server.savedPairs = init?.body;
          return Response.json({ sourceId: "q", status: "ready" });
        case "GET /api/billing/entitlements":
          return Response.json({ limits: { allowScheduledResync: true } });
        default:
          return Response.json({ code: "error.notFound" }, { status: 404 });
      }
    },
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Lets the requests and popups settle until the check holds. */
const until = (check: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      check();
    },
    { timeout: 10_000 },
  );

const show = async (
  sources: KnowledgeSource[],
  {
    role = MemberRole.OWNER,
    address = "",
    publishWaiting = false,
  }: { role?: string; address?: string; publishWaiting?: boolean } = {},
) => {
  server.sources = sources;
  state.role = role;
  window.history.replaceState(null, "", PAGE + address);
  // The app's own client: what fails is said once, not in a toast as well.
  const client = createQueryClient();
  client.setQueryDefaults([], { retryDelay: 0 });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AgentWorkspaceContext
          value={{
            detail: undefined,
            liveVersion: null,
            newestVersion: null,
            hasDraft: publishWaiting,
            publishWaiting,
            openTest: () => undefined,
          }}
        >
          <KnowledgeView agentId="agent-1" />
        </AgentWorkspaceContext>
      </QueryClientProvider>,
    ),
  );
  await until(() => {
    expect(host.querySelector("[aria-busy=true]")).toBeNull();
    // Without a source there is one thing to do, and no line for these.
    if (sources.length > 0) {
      expect(requests).toContain(`GET ${API}/inquiries?status=open`);
    }
  });
};

const rows = () => [
  ...host.querySelectorAll<HTMLElement>('[aria-label="Sources"] li'),
];
/** By its own name: a warning can name another source. */
const row = (name: string) =>
  rows().find((li) => text(li.querySelector('[id^="source-"]')).includes(name));
const text = (element: Element | null | undefined) =>
  element?.textContent ?? "";
/** What a row's Status column says, with the column's name read before it. */
const status = (name: string) =>
  text(row(name)?.querySelector("[data-slot=record-cell]"));
/** The sheet that is open: Add sources stays in the page while it is closed. */
const dialog = () => document.querySelector('[role="dialog"]:not([hidden])');
const button = (name: string, within: ParentNode = document) =>
  [
    ...within.querySelectorAll<HTMLElement>(
      "button, [role=menuitem], [role=button]",
    ),
  ].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const press = (name: string, within: ParentNode = document) =>
  act(async () => {
    const target = button(name, within);
    if (!target) throw new Error(`Nothing called "${name}" to press`);
    target.click();
  });
const menuOf = async (name: string) => {
  await press(`Actions for ${name}`);
  await until(() =>
    expect(document.querySelector('[role="menuitem"]')).not.toBeNull(),
  );
  const items = [...document.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent,
  );
  return items;
};
const openSheet = async (name: string) => {
  await press(name, row(name));
  await until(() => expect(text(dialog())).toContain(name));
};

/** Issue #623: what makes the agent answer badly, said where it is fixed. */
describe("what needs attention", () => {
  const SOURCES = [
    source("s-scan", "Scanned menu.pdf", { type: "file" }),
    source("s-old", "Old fees"),
    source("s-new", "New fees"),
    source("s-ok", "Returns"),
  ];

  it("marks each flagged source, with a plain reason and a fix", async () => {
    server.health = {
      sources: [
        flag("s-scan", "unreadable"),
        flag("s-old", "conflicting", ["s-new", "New fees"]),
        { sourceId: "s-new", status: "healthy", flags: [] },
        { sourceId: "s-ok", status: "healthy", flags: [] },
      ],
    };
    await show(SOURCES);
    await until(() =>
      expect(status("Scanned menu.pdf")).toBe("Status: Needs attention"),
    );
    expect(requests).toContain(`GET ${API}/sources/health`);
    expect(status("Old fees")).toBe("Status: Needs attention");
    expect(status("New fees")).toBe("Status: Ready");
    expect(status("Returns")).toBe("Status: Ready");
    // One reason per row, in a few words.
    expect(text(row("Scanned menu.pdf"))).toContain("Almost no readable text");
    expect(text(row("Old fees"))).toContain(
      "Disagrees with “\u2068New fees\u2069”",
    );

    // A standing summary: announced politely, not as an alert.
    const notice = [...host.querySelectorAll('[role="status"]')].find((item) =>
      text(item).includes("2 sources need attention"),
    );
    expect(notice).toBeDefined();
    expect(document.querySelector('[role="alert"]')).toBeNull();

    await openSheet("Scanned menu.pdf");
    expect(text(dialog())).toContain("Almost no readable text was found.");
    expect(text(dialog())).toContain(
      "Probably a scan. Upload a text version, or paste the text.",
    );
    // The fix opens the adding on the tab that helps.
    await press("Upload another file");
    await until(() => expect(window.location.search).toBe("?add=files"));
  });

  it("opens the source that another one contradicts", async () => {
    server.health = {
      sources: [flag("s-old", "conflicting", ["s-new", "New fees"])],
    };
    await show(SOURCES, { address: "?source=s-old" });
    await until(() =>
      expect(text(dialog())).toContain(
        // The other name keeps its own direction, isolated.
        "Disagrees with “\u2068New fees\u2069”.",
      ),
    );
    expect(text(dialog())).toContain(
      "Keep the right one and delete the outdated one.",
    );
    await press("Open the other source");
    await until(() => expect(window.location.search).toBe("?source=s-new"));
    expect(text(dialog()?.querySelector("h2"))).toBe("New fees");
  });

  it("filters the list to them, or opens the only one", async () => {
    server.health = {
      sources: [flag("s-scan", "unreadable"), flag("s-ok", "unreadable")],
    };
    await show(SOURCES);
    await until(() => expect(text(host)).toContain("2 sources need attention"));
    await press("Show");
    await until(() => expect(rows()).toHaveLength(2));
    expect(button("Remove filter: Status: Needs attention")).toBeDefined();
    // Every row says it now, so the line above goes.
    expect(text(host)).not.toContain("2 sources need attention");
    await act(async () => root.unmount());

    root = createRoot(host);
    server.health = { sources: [flag("s-ok", "unreadable")] };
    await show(SOURCES);
    await until(() => expect(text(host)).toContain("1 source needs attention"));
    await press("Show");
    await until(() => expect(window.location.search).toBe("?source=s-ok"));
  });

  it("counts a source that failed too, and shows both kinds", async () => {
    server.health = { sources: [flag("s-scan", "unreadable")] };
    await show([
      ...SOURCES,
      source("s-bad", "Prices.pdf", { type: "file", status: "failed" }),
    ]);
    await until(() =>
      expect(text(host)).toContain("1 failed, 1 needs attention"),
    );
    await press("Show");
    await until(() => expect(rows()).toHaveLength(2));
    expect(status("Scanned menu.pdf")).toBe("Status: Needs attention");
    expect(status("Prices.pdf")).toBe("Status: Failed");
    expect(button("Remove filter: Status: Needs attention")).toBeDefined();
    expect(text(host)).not.toContain("1 failed, 1 needs attention");

    // With one kind left out of the list, the line has something to say again.
    await press("Remove filter: Status: Failed");
    await until(() => expect(rows()).toHaveLength(1));
    expect(text(host)).toContain("1 failed, 1 needs attention");
  });

  it("says that sources failed when nothing else is wrong", async () => {
    await show([
      ...SOURCES,
      source("s-bad", "Prices.pdf", { type: "file", status: "failed" }),
    ]);
    await until(() => expect(text(host)).toContain("1 source failed"));
    expect(text(host)).not.toContain("needs attention");
  });

  it("says nothing when every source is healthy", async () => {
    server.health = {
      sources: SOURCES.map(({ id }) => ({
        sourceId: id,
        status: "healthy",
        flags: [],
      })),
    };
    await show(SOURCES);
    await until(() =>
      expect(SOURCES.map(({ name }) => status(name))).toEqual(
        SOURCES.map(() => "Status: Ready"),
      ),
    );
    expect(text(host)).not.toContain("attention");
  });

  it("still lists the sources when the check fails", async () => {
    server.health = Response.json({ code: "error.unknown" }, { status: 500 });
    await show(SOURCES);
    await until(() => expect(status("Returns")).toBe("Status: Ready"));
    expect(rows()).toHaveLength(4);
    expect(text(host)).not.toContain("attention");
  });

  it("drops a flag whose other source was deleted, and one not listed", async () => {
    server.health = {
      sources: [
        flag("s-new", "duplicate", ["s-old", "Old fees"]),
        flag("s-gone", "duplicate", ["s-ok", "Returns"]),
      ],
    };
    await show(SOURCES.filter(({ id }) => id !== "s-old"));
    await until(() => expect(status("New fees")).toBe("Status: Ready"));
    expect(text(host)).not.toContain("attention");
  });

  it("does not ask while no source is ready", async () => {
    await show([source("s-new", "New", { status: "indexing" })]);
    expect(status("New")).toBe("Status: Processing");
    expect(requests).not.toContain(`GET ${API}/sources/health`);
  });
});

describe("unanswered questions", () => {
  const link = () => host.querySelector('a[href$="/knowledge/unanswered"]');

  it("are one row with their number", async () => {
    server.inquiries = [question(1), question(2)];
    await show([source("s", "Returns")]);
    await until(() => expect(link()).not.toBeNull());
    expect(link()?.getAttribute("href")).toBe(
      "/dashboard/acme/agents/agent-1/knowledge/unanswered",
    );
    expect(text(link())).toBe("Unanswered questions2");
  });

  it("are 100+ when the list hits the API's limit", async () => {
    server.inquiries = Array.from({ length: 100 }, (_, i) => question(i));
    await show([source("s", "Returns")]);
    await until(() => expect(text(link())).toBe("Unanswered questions100+"));
  });

  it("leave an empty page to its one button", async () => {
    server.inquiries = [question(1)];
    await show([]);
    expect(button("Add sources")).toBeDefined();
    expect(link()).toBeNull();
  });

  it("are not there when every question is answered", async () => {
    await show([source("s", "Returns")]);
    expect(link()).toBeNull();
  });
});

const failed = (name: string, sourceId: string | null): UploadItem => ({
  id: name,
  name,
  size: 1,
  contentType: "application/pdf",
  stage: "failed",
  progress: 0,
  sourceId,
  error: { summary: "It did not work" },
});
const nothing = () => undefined;

it("says a failed file once: its own row does, once it is on the server", async () => {
  const show = (items: UploadItem[]) =>
    act(async () =>
      root.render(
        <KnowledgeNotices
          attentionCount={0}
          failedCount={0}
          onShowAttention={nothing}
          readingUrl={null}
          uploads={{
            items,
            addFiles: () => [],
            cancel: nothing,
            retry: nothing,
            remove: nothing,
            clearFinished: nothing,
          }}
          onReviewUploads={nothing}
        />,
      ),
    );

  await show([failed("a.pdf", "s-1")]);
  expect(text(host)).toBe("");
  await show([failed("a.pdf", "s-1"), failed("b.pdf", null)]);
  expect(text(host)).toBe("Files not added: 1Review");
});

describe("who may do what", () => {
  const SOURCES = [
    source("f", "doc.pdf", { type: "file", status: "failed" }),
    source("q", "FAQ", { type: "qa", publishable: true }),
    source("p", "Returns", {
      publishable: true,
      publicSlug: "returns",
      publishedAt: DAY,
    }),
  ];
  const WEBSITE = source("w", "https://example.com", { type: "url" });

  it("shows a member the list, and nothing to change it with", async () => {
    await show([...SOURCES, WEBSITE], { role: MemberRole.MEMBER });
    expect(rows()).toHaveLength(4);
    for (const { name } of SOURCES) {
      expect(button(`Actions for ${name}`)).toBeUndefined();
    }
    expect(button("Actions for example.com")).toBeUndefined();
    expect(button("Process again")).toBeUndefined();
    expect(button("Add sources")).toBeUndefined();
    // Nor does the page ask for what only an admin may see.
    expect(requests.filter((url) => url.includes("integrations"))).toEqual([]);

    // Everyone sees what is public, and where.
    await openSheet("Returns");
    expect(
      dialog()?.querySelector('a[href="/en/help/acme/returns"]')?.textContent,
    ).toContain("View page");
    expect(dialog()?.querySelector('[role="switch"]')).toBeNull();
    expect(button("Delete", dialog()!)).toBeUndefined();
    await press("Close", dialog()!);
    await openSheet("example.com");
    expect(button("Refresh now", dialog()!)).toBeUndefined();
    expect(button("Delete", dialog()!)).toBeUndefined();
  });

  it("opens no adding for a member, whatever the address says", async () => {
    await show(SOURCES, { role: MemberRole.MEMBER, address: "?add=text" });
    expect(dialog()).toBeNull();
  });

  it.each([MemberRole.ADMIN, MemberRole.OWNER])(
    "lets an %s process again, edit, publish and delete",
    async (role) => {
      await show(SOURCES, { role });
      expect(button("Process again", row("doc.pdf"))).toBeDefined();
      expect(await menuOf("doc.pdf")).toEqual(["Process again", "Delete"]);
      expect(button("Delete doc.pdf")).toBeDefined();
      await act(async () => root.unmount());

      root = createRoot(host);
      await show(SOURCES, { role, address: "?source=q" });
      await until(() => expect(button("Edit", dialog()!)).toBeDefined());
      expect(button("Delete", dialog()!)).toBeDefined();
      const publish = () => dialog()?.querySelector('[role="switch"]');
      expect(publish()?.getAttribute("aria-checked")).toBe("false");
      await act(async () => root.unmount());

      // The Q&A set can be published; the published article hidden.
      root = createRoot(host);
      await show(SOURCES, { role, address: "?source=p" });
      await until(() => expect(button("Delete", dialog()!)).toBeDefined());
      expect(publish()?.getAttribute("aria-checked")).toBe("true");
    },
  );

  // Issue #1074: a changed page should not have to wait for the schedule.
  it("offers Refresh now on a healthy website only", async () => {
    await show([WEBSITE, source("t", "Note")]);
    expect(await menuOf("example.com")).toEqual(["Refresh now", "Delete"]);
    await act(async () => root.unmount());

    // Failed: "Process again" is the one button. Text cannot be read again.
    root = createRoot(host);
    await show([{ ...WEBSITE, status: "failed" }]);
    expect(await menuOf("example.com")).toEqual(["Process again", "Delete"]);
    await act(async () => root.unmount());

    root = createRoot(host);
    await show([source("t", "Note")]);
    expect(await menuOf("Note")).toEqual(["Delete"]);
  });

  // Reading a scan again finds no text either: its button does what it says.
  it("sends a scan that failed to the text tab, from its row", async () => {
    const lastError = "No extractable text found in document";
    await show([
      source("s", "scan.pdf", { type: "file", status: "failed", lastError }),
    ]);
    expect(text(row("scan.pdf"))).toContain("If it's a scan, paste the text.");
    expect(button("Process again", row("scan.pdf"))).toBeUndefined();
    expect(await menuOf("scan.pdf")).toEqual(["Process again", "Delete"]);
    await press("Paste the text", row("scan.pdf"));
    await until(() => expect(dialog()).not.toBeNull());
    const selected = document.querySelector('[role="tab"][aria-selected=true]');
    expect(text(selected)).toBe("Text");
  });
});

describe("the address and the focus", () => {
  const SOURCES = [source("a", "Returns"), source("b", "Delivery")];

  it("opens the source it names, and hands the focus back to its row", async () => {
    await show(SOURCES, { address: "?source=b&x=1" });
    await until(() => expect(text(dialog())).toContain("Delivery"));
    await press("Close", dialog()!);
    await until(() => expect(dialog()).toBeNull());
    expect(window.location.search).toBe("?x=1");
    expect(text(document.activeElement)).toBe("Delivery");
  });

  it("keeps the focus in the sheet that takes the source's place", async () => {
    server.health = { sources: [flag("scan", "unreadable")] };
    await show([source("scan", "Scanned menu.pdf", { type: "file" })], {
      address: "?source=scan",
    });
    await until(() => expect(button("Upload another file")).toBeDefined());
    // As in a browser, a sheet slides out first and lets go of the focus last.
    const leaving = dialog()!;
    Reflect.set(leaving, "getAnimations", () => [
      { finished: new Promise((resolve) => setTimeout(resolve, 100)) },
    ]);
    await press("Upload another file");
    await until(() => expect(text(dialog())).toContain("Add sources"));
    await until(() => expect(leaving.isConnected).toBe(false));
    expect(dialog()?.contains(document.activeElement)).toBe(true);
  });

  it("forgets a source that is not there", async () => {
    await show(SOURCES, { address: "?source=gone" });
    await until(() => expect(window.location.search).toBe(""));
    expect(dialog()).toBeNull();
  });

  it("opens Add sources on the tab it names", async () => {
    await show(SOURCES, { address: "?add=text" });
    await until(() => expect(text(dialog())).toContain("Add sources"));
    const selected = document.querySelector('[role="tab"][aria-selected=true]');
    expect(text(selected)).toBe("Text");
  });

  it("names a source in the question, deletes it and moves the focus on", async () => {
    await show(SOURCES);
    await menuOf("Returns");
    await press("Delete Returns");
    await until(() => expect(text(dialog())).toContain("Delete this source?"));
    expect(text(dialog())).toContain("Returns");
    await press("Delete", dialog()!);
    await until(() => expect(rows()).toHaveLength(1));
    expect(requests).toContain(`DELETE ${API}/sources/a`);
    await until(() => expect(dialog()).toBeNull());
    expect(document.activeElement).toBe(button("Add sources"));
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Source deleted", type: "success" }),
    );
  });

  it("moves the focus to the button of the empty page after the last one", async () => {
    await show([source("a", "Returns")]);
    await menuOf("Returns");
    await press("Delete Returns");
    await until(() => expect(text(dialog())).toContain("Delete this source?"));
    await press("Delete", dialog()!);
    await until(() => expect(text(host)).toContain("No sources yet"));
    await until(() => expect(dialog()).toBeNull());
    expect(document.activeElement).toBe(button("Add sources"));
  });

  it("keeps the question open, with the reason, when it cannot be deleted", async () => {
    server.refusesDelete = true;
    await show(SOURCES);
    await menuOf("Returns");
    await press("Delete Returns");
    await until(() => expect(text(dialog())).toContain("Delete this source?"));
    await press("Delete", dialog()!);
    await until(() =>
      expect(text(dialog()?.querySelector('[role="alert"]'))).toBe(
        "It is still processing. Try again in a moment.",
      ),
    );
    expect(rows()).toHaveLength(2);
    expect(toast).not.toHaveBeenCalled();
  });
});

/** The question over the sheet, or the sheet when nothing is asked. */
const top = () =>
  [...document.querySelectorAll('[role="dialog"]:not([hidden])')].at(-1);

describe("editing a Q&A set", () => {
  const answer = () => dialog()?.querySelectorAll("textarea")[1];
  const write = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(answer(), value);
      answer()?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const edit = async () => {
    await menuOf("Questions");
    await press("Edit Questions");
    await until(() => expect(answer()?.value).toBe("Yes."));
  };
  const isClosed = () => until(() => expect(dialog()).toBeNull());

  beforeEach(() => show([source("q", "Questions", { type: "qa" })]));

  it("asks before what is typed is lost", async () => {
    await edit();
    await write("Yes, everywhere.");
    await press("Close", dialog()!);
    await until(() => expect(text(top())).toContain("Leave without saving?"));
    await press("Keep editing", top());
    await until(() => expect(top()).toBe(dialog()));
    expect(answer()?.value).toBe("Yes, everywhere.");

    await press("Close", dialog()!);
    await until(() => expect(text(top())).toContain("Leave without saving?"));
    await press("Leave", top());
    await isClosed();
    expect(server.savedPairs).toBeUndefined();
    // The next time, the saved answer is there.
    await edit();
  });

  it("closes at once when nothing would be lost", async () => {
    await edit();
    await press("Close", dialog()!);
    await isClosed();

    // A changed answer put back, and an empty pair, are no loss.
    await edit();
    await write("No.");
    await write("Yes.");
    await press("Add another question", dialog()!);
    await press("Close", dialog()!);
    await isClosed();
    expect(server.savedPairs).toBeUndefined();
  });

  it("asks for the half that is missing, and saves nothing", async () => {
    await edit();
    await write("");
    await press("Save changes", dialog()!);
    expect(text(dialog())).toContain("Write a question and its answer.");

    // With a second question, the way out can also be to remove one.
    await press("Add another question", dialog()!);
    await press("Save changes", dialog()!);
    expect(text(dialog())).toContain("or remove the empty one.");
    expect(server.savedPairs).toBeUndefined();
  });

  it("saves over the set and closes without a question", async () => {
    await edit();
    await write("Yes, everywhere.");
    await press("Save changes", dialog()!);
    await isClosed();
    expect(server.savedPairs).toBe(
      JSON.stringify({
        content: JSON.stringify([
          { question: "Do you ship?", answer: "Yes, everywhere." },
        ]),
      }),
    );
  });
});

describe("one filled button", () => {
  const isFilled = (name: string) =>
    button(name)?.className.includes("bg-primary ") ?? false;

  it("is Add sources, unless changes wait to be published", async () => {
    await show([source("a", "Returns")]);
    expect(isFilled("Add sources")).toBe(true);
    await act(async () => root.unmount());

    root = createRoot(host);
    await show([source("a", "Returns")], { publishWaiting: true });
    expect(button("Add sources")).toBeDefined();
    expect(isFilled("Add sources")).toBe(false);
  });

  it("is in the empty state when there is nothing yet, only once", async () => {
    await show([]);
    expect(text(host)).toContain("No sources yet");
    expect(isFilled("Add sources")).toBe(true);
    expect(
      [...host.querySelectorAll("button")].filter(
        (item) => text(item) === "Add sources",
      ),
    ).toHaveLength(1);
  });

  it("tells a member of an empty agent whom to ask", async () => {
    await show([], { role: MemberRole.MEMBER });
    expect(text(host)).toContain("Ask an admin to add sources.");
    expect(button("Add sources")).toBeUndefined();
  });
});

it("keeps Try again, and the focus on it, until the sources are there", async () => {
  server.answersSources = () =>
    Response.json({ code: "error.server" }, { status: 500 });
  await show([source("a", "Returns")]);
  await until(() => expect(text(host)).toContain("Couldn't load your sources"));

  let arrive: () => void = nothing;
  server.answersSources = () =>
    new Promise((resolve) => {
      arrive = () => resolve(Response.json({ sources: server.sources }));
    });
  button("Try again")?.focus();
  await press("Try again");
  expect(text(host)).toContain("Couldn't load your sources");
  expect(document.activeElement).toBe(button("Try again"));
  expect(button("Try again")?.getAttribute("aria-disabled")).toBe("true");

  await act(async () => arrive());
  await until(() => expect(rows()).toHaveLength(1));
  expect(text(host)).not.toContain("Couldn't load");
});

it("shows 20 sources at a time", async () => {
  await show(
    Array.from({ length: 45 }, (_, i) => source(`s${i}`, `Source ${i}`)),
  );
  expect(rows()).toHaveLength(20);
  await press("Load more");
  expect(rows()).toHaveLength(40);
  await press("Load more");
  expect(rows()).toHaveLength(45);
  expect(button("Load more")).toBeUndefined();
});
