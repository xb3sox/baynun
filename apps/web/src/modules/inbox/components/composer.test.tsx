// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
