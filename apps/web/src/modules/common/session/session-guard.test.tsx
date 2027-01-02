// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "~/modules/auth/lib/api";
import { Composer } from "~/modules/inbox/components/composer";
import { inbox } from "~/modules/inbox/lib/api";

import { SessionGuard } from "./session-guard";
import { SignInRedirect } from "./sign-in-redirect";

/** A session that ends while somebody works (#1127). Real requests, fake server. */

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("~/lib/auth/client", () => ({
  authClient: { signOut: async () => ({ success: true }) },
}));
vi.mock("@workspace/analytics-web", () => ({ reset: () => undefined }));
vi.mock("next/navigation", () => ({ useParams: () => ({ locale: "en" }) }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/use-published-height", () => ({
  usePublishedHeight: () => undefined,
}));
vi.mock("~/modules/inbox/components/manage-canned-dialog", () => ({
  ManageCannedDialog: () => null,
}));

const PAGE = "/en/dashboard/acme/inbox/conv";
const SIGN_IN = `/en/auth/login?redirectTo=${encodeURIComponent(`${PAGE}?view=mine`)}`;

const onError = vi.fn<(error: Error) => void>();
const assign = vi.fn<(href: string) => void>();
const replace = vi.fn<(href: string) => void>();
let hasSession: boolean;
let paths: string[];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Page({ userId }: { userId: string }) {
  const send = useMutation({ ...inbox.mutations.send, onError });
  const signOut = useMutation(auth.mutations.signOut);
  // The auth client's own way out: it does not use the page's `fetch`.
  const rename = useMutation({
    mutationFn: async () => {
      throw Object.assign(new Error("Unauthorized"), { status: 401 });
    },
  });
  return (
    <>
      <SessionGuard />
      <button
        aria-label="sign-out"
        data-do="sign-out"
        onClick={() => signOut.mutate(undefined)}
      />
      <button
        aria-label="rename"
        data-do="rename"
        onClick={() => rename.mutate()}
      />
      <Composer
        organizationId="org"
        canManage={false}
        status="human_handling"
        draftOwner={{ userId, conversationId: "conv" }}
        isSending={send.isPending}
        onSend={(input) =>
          send.mutateAsync({
            organizationId: "org",
            conversationId: "conv",
            ...input,
          })
        }
      />
    </>
  );
}

const open = async (userId = "reem") => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Page userId={userId} />
      </QueryClientProvider>,
    ),
  );
};
const close = async () => {
  await act(async () => root.unmount());
  host.remove();
};
const box = () => host.querySelector("textarea");
const write = (text: string) =>
  act(async () => {
    Reflect.set(HTMLTextAreaElement.prototype, "value", text, box());
    box()?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (find: string) =>
  act(async () => host.querySelector<HTMLButtonElement>(find)?.click());
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

beforeEach(async () => {
  hasSession = false;
  paths = [];
  onError.mockReset();
  assign.mockReset();
  replace.mockReset();
  sessionStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", {
    origin: "http://localhost:3000",
    href: `http://localhost:3000${PAGE}?view=mine`,
    pathname: PAGE,
    search: "?view=mine",
    hash: "",
    assign,
    replace,
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "http://localhost:3000",
    );
    paths.push(url.pathname);
    if (url.pathname === "/api/auth/get-session") {
      return Response.json(hasSession ? { user: { id: "reem" } } : null);
    }
    return Response.json({ code: "error.unauthorized" }, { status: 401 });
  });
  await open();
});
afterEach(async () => {
  await close();
  vi.unstubAllGlobals();
});

describe("a session that ends while a reply is being sent", () => {
  it("leads to sign-in and back here, with the reply kept", async () => {
    await write("Yes, we open on Friday.");
    await press('button[type="submit"]');
    await settle();
    expect(assign.mock.calls).toEqual([[SIGN_IN]]);
    // Nothing says that the sending failed: the page is on its way out.
    expect(onError).not.toHaveBeenCalled();

    await close();
    await open();
    expect(box()?.value).toBe("Yes, we open on Friday.");
    // Until it is sent, or they sign out.
    await close();
    await open();
    expect(box()?.value).toBe("Yes, we open on Friday.");
  });

  it("keeps a private note a note", async () => {
    const toggle = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("inbox.composer.noteToggle"),
    );
    await act(async () => toggle?.click());
    await write("Regular customer");
    await press('button[type="submit"]');
    await settle();
    await close();
    await open();
    expect(box()?.value).toBe("Regular customer");
    expect(host.textContent).toContain("inbox.composer.noteHint");
  });

  it("does not show the reply to the next person who signs in", async () => {
    await write("Yes, we open on Friday.");
    await press('button[type="submit"]');
    await settle();
    await close();
    await open("sara");
    expect(box()?.value).toBe("");
    await close();
    await open();
    expect(box()?.value).toBe("");
  });
});

describe("other refusals", () => {
  it("leads to sign-in from a request in the background too, once", async () => {
    await act(async () => {
      void fetch("/api/organizations/org/inbox/counts");
      void fetch("/api/organizations/org/inbox/notifications");
    });
    await settle();
    expect(assign.mock.calls).toEqual([[SIGN_IN]]);
    expect(
      paths.filter((path) => path === "/api/auth/get-session"),
    ).toHaveLength(1);
  });

  it("leads to sign-in from what the auth client is refused", async () => {
    await press('[data-do="rename"]');
    await settle();
    expect(assign.mock.calls).toEqual([[SIGN_IN]]);
  });

  it("leaves a refusal alone while the session is there", async () => {
    hasSession = true;
    const response = await fetch("/api/organizations/org/inbox/counts");
    expect(response.status).toBe(401);
    await press('[data-do="rename"]');
    await settle();
    expect(assign).not.toHaveBeenCalled();
  });

  it("signing out leaves nothing that was written", async () => {
    await write("Yes, we open on Friday.");
    await press('[data-do="sign-out"]');
    await settle();
    await close();
    await open();
    expect(box()?.value).toBe("");
  });

  it("does not stand in the way of signing out", async () => {
    await press('[data-do="sign-out"]');
    const response = await fetch("/api/organizations/org/inbox/counts");
    expect(response.status).toBe(401);
    expect(assign).not.toHaveBeenCalled();
  });

  it("opens sign-in for a page with nobody signed in, not after signing out", async () => {
    await act(async () => root.render(<SignInRedirect />));
    expect(replace.mock.calls).toEqual([[SIGN_IN]]);
    await close();
    await open();
    await press('[data-do="sign-out"]');
    await act(async () => root.render(<SignInRedirect />));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it("names no page for the bare dashboard: sign-in knows the workspace", async () => {
    Object.assign(window.location, { pathname: "/en/dashboard", search: "" });
    await act(async () => root.render(<SignInRedirect />));
    expect(replace.mock.calls).toEqual([["/en/auth/login"]]);
  });

  it("asks nothing about other sites", async () => {
    await fetch("https://example.com/api/thing");
    expect(paths).toEqual(["/api/thing"]);
    expect(assign).not.toHaveBeenCalled();
  });
});
