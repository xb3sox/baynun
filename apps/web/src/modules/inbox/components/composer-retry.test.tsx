// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inbox } from "../lib/api";
import { Composer } from "./composer";

vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/use-published-height", () => ({
  usePublishedHeight: () => undefined,
}));
vi.mock("./manage-canned-dialog", () => ({ ManageCannedDialog: () => null }));

function Draft() {
  const send = useMutation(inbox.mutations.send);
  return (
    <Composer
      organizationId="org"
      canManage={false}
      status="human_handling"
      isSending={send.isPending}
      onSend={(input) =>
        send.mutateAsync({
          organizationId: "org",
          conversationId: "conv",
          ...input,
        })
      }
    />
  );
}

describe("retrying a draft (#1283)", () => {
  const client = new QueryClient();
  const host = document.createElement("div");
  let root: ReturnType<typeof createRoot>;
  const requests: { route: string; draftId: unknown }[] = [];

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    requests.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input, init);
        const body: unknown = await request.json();
        requests.push({
          route: new URL(request.url).pathname,
          draftId:
            body && typeof body === "object" && "draftId" in body
              ? body.draftId
              : undefined,
        });
        if (requests.length === 1) throw new Error("Response lost");
        return Response.json({ message: { id: "sent" } }, { status: 201 });
      }),
    );
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Draft />
        </QueryClientProvider>,
      ),
    );
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  });

  const type = (text: string) =>
    act(async () => {
      const box = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });

  const submit = () =>
    act(async () =>
      host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );

  it.each(["messages", "notes"])(
    "keeps the %s id only until the send succeeds",
    async (route) => {
      if (route === "notes") {
        const toggle = [...host.querySelectorAll("button")].find((button) =>
          button.textContent.includes("inbox.composer.noteToggle"),
        );
        await act(async () => toggle!.click());
      }
      await type("Hello");
      await submit();
      expect(host.querySelector("textarea")!.value).toBe("Hello");
      await submit();
      expect(host.querySelector("textarea")!.value).toBe("");
      await type("Hello");
      await submit();
      expect(requests).toHaveLength(3);
      expect(requests[0]?.route.endsWith(`/conv/${route}`)).toBe(true);
      expect(requests[0]?.draftId).toEqual(expect.any(String));
      expect(requests[1]?.draftId).toBe(requests[0]?.draftId);
      expect(requests[2]?.draftId).not.toBe(requests[0]?.draftId);
    },
  );

  it("gives an edited draft a new id", async () => {
    await type("Hi");
    await submit();
    await type("Hi again");
    await submit();
    expect(requests).toHaveLength(2);
    expect(requests[1]?.draftId).not.toBe(requests[0]?.draftId);
  });
});
