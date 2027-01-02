// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { forgetDrafts, keepDraft } from "../lib/kept-draft";
import { click, findButton, mount, type, unmountAll } from "../lib/test-dom";
import { Composer } from "./composer";

import type { ComponentProps } from "react";

vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: "en" }),
  useRouter: () => ({ push: () => undefined, prefetch: () => undefined }),
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

type Props = ComponentProps<typeof Composer>;

const onSend = vi.fn<Props["onSend"]>(async () => undefined);
const onDraftChange = vi.fn<(hasDraft: boolean) => void>();

const at = (conversationId: string, userId = "reem") => ({
  draftOwner: { userId, conversationId },
});

async function setup(props: Partial<Props> = {}) {
  const { host } = await mount(
    <QueryClientProvider client={new QueryClient()}>
      <Composer
        organizationId="org-1"
        canManage={false}
        status="human_handling"
        isSending={false}
        onSend={onSend}
        onDraftChange={onDraftChange}
        {...props}
      />
    </QueryClientProvider>,
  );
  const field = () => host.querySelector("textarea");
  return {
    host,
    field,
    replyTab: () => findButton(host, "inbox.composer.replyLabel"),
    noteTab: () => findButton(host, "inbox.composer.noteToggle"),
    write: async (value: string) => {
      const textarea = field();
      if (!textarea) throw new Error("No field to write in");
      await type(textarea, value);
    },
    send: () => {
      const button = host.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      );
      if (!button) throw new Error("No send button");
      return button;
    },
  };
}

describe("the reply box", () => {
  beforeEach(() => {
    onSend.mockClear();
    onDraftChange.mockClear();
  });
  afterEach(unmountAll);

  it("sends a reply to the customer", async () => {
    const box = await setup();
    await box.write("On its way");
    await click(box.send());
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend.mock.lastCall?.[0]).toMatchObject({
      content: "On its way",
      internal: false,
    });
  });

  it("never carries a reply into a note, or a note into a reply", async () => {
    const box = await setup({ canTranslate: true });
    await box.write("Dear customer");
    await click(box.noteTab());
    expect(box.field()?.value).toBe("");

    await box.write("She pays late");
    await click(box.send());
    expect(onSend).toHaveBeenCalledOnce();
    expect(onSend.mock.lastCall?.[0]).toMatchObject({
      content: "She pays late",
      internal: true,
      translate: false,
    });

    await click(box.replyTab());
    expect(box.field()?.value).toBe("Dear customer");
  });

  it("says a note is a note in its name, its hint and its button", async () => {
    const box = await setup();
    await click(box.noteTab());
    expect(box.noteTab().getAttribute("aria-pressed")).toBe("true");
    expect(box.replyTab().getAttribute("aria-pressed")).toBe("false");
    expect(box.field()?.getAttribute("aria-label")).toBe(
      "inbox.composer.noteLabel",
    );
    expect(box.host.textContent).toContain("inbox.composer.noteHint");
    expect(box.send().textContent).toBe("inbox.composer.addNote");
  });

  it("says who has the conversation before a reply, never over a note", async () => {
    const box = await setup({ answeredBy: "Reem", canTranslate: true });
    const hint = () =>
      document.getElementById(
        box.field()?.getAttribute("aria-describedby") ?? "",
      )?.textContent;
    expect(hint()).toBe("inbox.composer.answeredByHint");
    await click(box.noteTab());
    expect(hint()).toBe("inbox.composer.noteHint");
  });

  it.each(["active", "closed", "escalated"] as const)(
    "takes a note but no reply while the conversation is %s",
    async (status) => {
      const box = await setup({ status });
      expect(box.field()).toBeNull();
      await click(box.noteTab());
      expect(box.field()).not.toBeNull();
    },
  );

  it("opens from its own button, and goes on in the field", async () => {
    const run = vi.fn<() => void>();
    const unblock = { label: "Take over", isBusy: false, run };
    const client = new QueryClient();
    const at = (status: Props["status"]) => (
      <QueryClientProvider client={client}>
        <Composer
          organizationId="org-1"
          canManage={false}
          status={status}
          unblock={unblock}
          isSending={false}
          onSend={onSend}
        />
      </QueryClientProvider>
    );
    const { host, update } = await mount(at("active"));
    const button = findButton(host, "Take over");
    button.focus();
    await click(button);
    expect(run).toHaveBeenCalledOnce();
    await update(at("human_handling"));
    expect(host.textContent).not.toContain("Take over");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("offers no way in where the customer is answered elsewhere", async () => {
    const unblock = {
      label: "Take over",
      isBusy: false,
      run: vi.fn<() => void>(),
    };
    const elsewhere: Partial<Props>[] = [
      { status: "escalated" },
      { status: "active", channel: "chatwoot" },
      { status: "active", parentHref: "/inbox/parent" },
    ];
    for (const props of elsewhere) {
      const box = await setup({ ...props, unblock });
      expect(box.host.textContent).not.toContain("Take over");
    }
    const note = await setup({ status: "active", unblock });
    await click(note.noteTab());
    expect(note.host.textContent).not.toContain("Take over");
  });

  describe("what is written and not sent yet", () => {
    beforeEach(() => sessionStorage.clear());

    it("is there again after another chat, and only in its own", async () => {
      const first = await setup(at("c1"));
      await first.write("We open at nine");
      await unmountAll();
      const other = await setup(at("c2"));
      expect(other.field()?.value).toBe("");
      await other.write("Your order left");
      await unmountAll();
      expect((await setup(at("c1"))).field()?.value).toBe("We open at nine");
      expect((await setup(at("c2"))).field()?.value).toBe("Your order left");
    });

    it("is not shown in another workspace, or to another person", async () => {
      const box = await setup(at("c1"));
      await box.write("We open at nine");
      await unmountAll();
      const elsewhere = await setup({ ...at("c1"), organizationId: "org-2" });
      expect(elsewhere.field()?.value).toBe("");
      await unmountAll();
      expect((await setup(at("c1", "sara"))).field()?.value).toBe("");
      await unmountAll();
      expect((await setup(at("c1"))).field()?.value).toBe("");
    });

    it("leaves the box when somebody else takes over the page", async () => {
      const client = new QueryClient();
      const page = (userId: string | undefined) => (
        <QueryClientProvider client={client}>
          <Composer
            organizationId="org-1"
            canManage={false}
            status="human_handling"
            draftOwner={userId ? at("c1", userId).draftOwner : undefined}
            isSending={false}
            onSend={onSend}
          />
        </QueryClientProvider>
      );
      const { host, update } = await mount(page("reem"));
      const field = () => host.querySelector("textarea")!;
      await type(field(), "We open at nine");
      await update(page(undefined));
      expect(field().value).toBe("We open at nine");
      await update(page("sara"));
      expect(field().value).toBe("");
      expect(sessionStorage.getItem("inbox-kept-draft") ?? "").not.toContain(
        "nine",
      );
    });

    it("stays forgotten when the page drops its person after signing out", async () => {
      const client = new QueryClient();
      const page = (draftOwner: Props["draftOwner"]) => (
        <QueryClientProvider client={client}>
          <Composer
            organizationId="org-1"
            canManage={false}
            status="human_handling"
            draftOwner={draftOwner}
            isSending={false}
            onSend={onSend}
          />
        </QueryClientProvider>
      );
      const { host, update } = await mount(page(at("c1").draftOwner));
      await type(host.querySelector("textarea")!, "We open at nine");
      forgetDrafts();
      await update(page(undefined));
      expect(sessionStorage.getItem("inbox-kept-draft")).toBeNull();
    });

    it("brings a note back as a note, never in the reply box", async () => {
      const box = await setup(at("c1"));
      await box.write("Dear customer");
      await click(box.noteTab());
      await box.write("She pays late");
      await unmountAll();
      const again = await setup(at("c1"));
      expect(again.noteTab().getAttribute("aria-pressed")).toBe("true");
      expect(again.field()?.value).toBe("She pays late");
      await click(again.replyTab());
      expect(again.field()?.value).toBe("Dear customer");
    });

    it("waits for the name of its writer, and keeps what was typed until then", async () => {
      keepDraft({
        userId: "reem",
        organizationId: "org-1",
        conversationId: "c1",
        reply: "Old reply",
        note: "Old note",
        isNote: false,
        attempts: {},
      });
      const client = new QueryClient();
      const page = (draftOwner: Props["draftOwner"]) => (
        <QueryClientProvider client={client}>
          <Composer
            organizationId="org-1"
            canManage={false}
            status="human_handling"
            draftOwner={draftOwner}
            isSending={false}
            onSend={onSend}
          />
        </QueryClientProvider>
      );
      const { host, update } = await mount(page(undefined));
      await type(host.querySelector("textarea")!, "New reply");
      await update(page(at("c1").draftOwner));
      expect(host.querySelector("textarea")?.value).toBe("New reply");
      await click(findButton(host, "inbox.composer.noteToggle"));
      expect(host.querySelector("textarea")?.value).toBe("Old note");
    });

    it("is gone once sent, and the other one stays", async () => {
      const box = await setup(at("c1"));
      await box.write("Dear customer");
      await click(box.noteTab());
      await box.write("She pays late");
      await click(box.send());
      await unmountAll();
      const again = await setup(at("c1"));
      expect(again.field()?.value).toBe("Dear customer");
      await click(again.noteTab());
      expect(again.field()?.value).toBe("");
    });

    it("is gone too when the answer comes after they left the chat", async () => {
      onSend.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(resolve, 20)),
      );
      const box = await setup(at("c1"));
      await box.write("We open at nine");
      await click(box.send());
      await unmountAll();
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect((await setup(at("c1"))).field()?.value).toBe("");
    });

    it("goes out under the same id after a lost answer and a reload", async () => {
      onSend.mockRejectedValueOnce(new Error("Response lost"));
      const box = await setup(at("c1"));
      await box.write("We open at nine");
      await click(box.send());
      await unmountAll();
      const again = await setup(at("c1"));
      expect(again.field()?.value).toBe("We open at nine");
      await click(again.send());
      const [first, second] = onSend.mock.calls;
      expect(second?.[0].draftId).toBe(first?.[0].draftId);
    });
  });

  it("fills Send only while something can be sent", async () => {
    const box = await setup();
    const quiet = box.send().className;
    expect(box.send().disabled).toBe(true);
    await box.write("Hello");
    expect(box.send().disabled).toBe(false);
    expect(box.send().className).not.toBe(quiet);
    expect(onDraftChange).toHaveBeenLastCalledWith(true);
    await box.write("   ");
    expect(box.send().className).toBe(quiet);
    expect(onDraftChange).toHaveBeenLastCalledWith(false);
  });

  it("holds a reply, never a note, over someone else's reply", async () => {
    const box = await setup({ collision: true });
    expect(box.host.querySelector('[role="alert"]')).not.toBeNull();
    await click(box.noteTab());
    expect(box.host.querySelector('[role="alert"]')).toBeNull();
  });

  it("offers only a template once the WhatsApp window has closed", async () => {
    const box = await setup({
      channel: "whatsapp",
      whatsapp: { connectionId: "wa-1", windowOpen: false, optedOut: false },
      templateComposer: <hr data-testid="template" />,
    });
    expect(box.host.querySelector('[data-testid="template"]')).not.toBeNull();
    expect(box.field()).toBeNull();
    await click(box.noteTab());
    expect(box.host.querySelector('[data-testid="template"]')).toBeNull();
    expect(box.field()).not.toBeNull();
  });
});
