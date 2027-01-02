// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { ManageLabelsDialog } from "./manage-labels-dialog";

import type { Root } from "react-dom/client";

/**
 * The window behind Labels, Statuses and Saved replies, played through its
 * labels: one form at a time, nothing typed is lost, nothing goes unasked.
 */

const ORG = "org-1";
const LABELS = [
  { id: "l1", name: "VIP", color: "success" },
  { id: "l2", name: "Refund", color: "warning" },
];

const copy = vi.hoisted((): { t?: unknown } => ({}));

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: copy.t, i18n: { language: "en" } }),
}));

let host: HTMLDivElement;
let root: Root;
/** The next answer to a change; the label list is always served. */
let answer: () => Response;
let changes: { method: string; path: string; body: unknown }[];

function Page() {
  const [open, setOpen] = useState(true);
  return (
    <ManageLabelsDialog
      organizationId={ORG}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

/** Lets the requests and popups settle until the check holds. */
const until = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    check();
  });

const all = (selector: string) => [
  ...document.querySelectorAll<HTMLElement>(selector),
];
const button = (name: string) =>
  all("button").find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name,
  );
const click = (element: HTMLElement | undefined) => {
  if (!element) throw new Error("there is nothing to click");
  return act(async () => element.click());
};
const loaded = () => until(() => expect(button("Add label")).toBeDefined());
const field = () => document.querySelector<HTMLInputElement>("form input");
const type = (text: string) =>
  act(async () => {
    const input = field();
    if (!input) throw new Error("no form is open");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const fromMenu = async (name: string, action: string) => {
  await click(button(`Actions for ${name}`));
  await until(() => expect(all('[role="menuitem"]')).not.toHaveLength(0));
  await click(
    all('[role="menuitem"]').find((item) => item.textContent === action),
  );
};

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  copy.t = t;
  changes = [];
  answer = () => Response.json({});
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // A wide screen, where the question is a small window and not a drawer.
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : input,
        "http://localhost",
      );
      const method = init?.method ?? "GET";
      if (method === "GET") return Response.json({ labels: LABELS });
      const sent = await new Response(init?.body).text();
      changes.push({
        method,
        path: pathname.split("/inbox/").at(-1) ?? "",
        body: sent ? JSON.parse(sent) : undefined,
      });
      return answer();
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
      </QueryClientProvider>,
    ),
  );
  await loaded();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("managing the workspace's labels", () => {
  it("opens one form at a time, in the row it belongs to", async () => {
    await fromMenu("VIP", "Edit");
    await until(() => expect(field()?.value).toBe("VIP"));
    expect(button("Actions for VIP")).toBeUndefined();
    expect(button("Add label")).toBeUndefined();

    await fromMenu("Refund", "Edit");
    await until(() => expect(field()?.value).toBe("Refund"));
    expect(all("form")).toHaveLength(1);
    expect(button("Actions for VIP")).toBeDefined();
  });

  it("leaves the form on Escape, and the window on the next one", async () => {
    const escape = () =>
      act(async () => {
        (field() ?? all('[role="dialog"]')[0])?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
    await click(button("Add label"));
    await until(() => expect(field()).not.toBeNull());
    await escape();
    await until(() => expect(field()).toBeNull());
    expect(all('[role="dialog"]')).toHaveLength(1);

    await escape();
    await until(() => expect(all('[role="dialog"]')).toHaveLength(0));
  });

  it("keeps what was typed when the name is taken, and says why there", async () => {
    answer = () =>
      Response.json(
        { code: "label.name_conflict", message: "taken" },
        { status: 409 },
      );
    await click(button("Add label"));
    await until(() => expect(field()).not.toBeNull());
    await type("VIP");
    await click(button("Add label"));
    await until(() =>
      expect(field()?.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(changes).toEqual([
      {
        method: "POST",
        path: "labels",
        body: { name: "VIP", color: "primary" },
      },
    ]);
    expect(field()?.value).toBe("VIP");
    const reason = field()?.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(reason)?.textContent).toBe(
      "A label with this name already exists.",
    );
  });

  it("asks before it deletes, and keeps the question when refused", async () => {
    answer = () => Response.json({ message: "no" }, { status: 500 });
    await fromMenu("Refund", "Delete");
    const question = () => all('[role="alertdialog"], [role="dialog"]').at(-1);
    await until(() => expect(question()?.textContent).toContain("“Refund”"));
    expect(changes).toEqual([]);

    const confirm = () =>
      [...(question()?.querySelectorAll("button") ?? [])].find(
        (item) => item.textContent === "Delete",
      );
    await click(confirm());
    await until(() =>
      expect(question()?.querySelector('[role="alert"]')).not.toBeNull(),
    );
    expect(changes).toEqual([
      { method: "DELETE", path: "labels/l2", body: undefined },
    ]);

    answer = () => Response.json({});
    await click(confirm());
    await until(() => expect(document.body.textContent).not.toContain("“"));
    expect(changes).toHaveLength(2);
  });

  it("keeps a half-written form when another label is deleted", async () => {
    await fromMenu("VIP", "Edit");
    await until(() => expect(field()).not.toBeNull());
    await type("VIP customers");
    await fromMenu("Refund", "Delete");
    const confirm = () => all("button").find((b) => b.textContent === "Delete");
    await until(() => expect(confirm()).toBeDefined());
    await click(confirm());
    await until(() => expect(changes).toHaveLength(1));
    await until(() => expect(confirm()).toBeUndefined());
    expect(field()?.value).toBe("VIP customers");
  });
});
