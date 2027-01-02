// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { InviteForm } from "./invite-form";
import { LazyWaitlistForm } from "./lazy-waitlist-form";
import { WaitlistForm } from "./waitlist-form";

const { join } = vi.hoisted(() => ({
  join: vi.fn<() => Promise<{ error: string | null }>>(),
}));

vi.mock("./actions", () => ({ joinWaitlistAction: join }));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
vi.mock("@workspace/i18n", () => ({
  Trans: () => null,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
// The answers are not what is tested here: every form is valid.
vi.mock("@hookform/resolvers/standard-schema", () => ({
  standardSchemaResolver: () => (values: unknown) => ({ values, errors: {} }),
}));

afterEach(() => {
  document.body.replaceChildren();
});

const FORMS = [
  [
    "sign-up",
    <WaitlistForm
      key="sign-up"
      heardFrom={{ label: "", placeholder: "", items: [] }}
    />,
  ],
  ["home page", <InviteForm key="home" />],
] as const;

const send = async (form: React.ReactNode) => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => createRoot(host).render(form));
  const button = host.querySelector<HTMLButtonElement>('[type="submit"]');
  button?.focus();
  expect(document.activeElement).toBe(button);
  await act(async () => button?.click());
  return host;
};

it.each(FORMS)("%s: moves focus to the message once sent", async (_, form) => {
  join.mockResolvedValue({ error: null });
  const host = await send(form);
  const message = host.querySelector('[data-testid="waitlist-success"]');
  expect(message).not.toBeNull();
  expect(document.activeElement).toBe(message);
});

it.each(FORMS)("%s: types an email left to right", async (_, form) => {
  const host = document.createElement("div");
  await act(async () => createRoot(host).render(form));
  expect(host.querySelector('[type="email"]')?.getAttribute("dir")).toBe("ltr");
});

it("sign-up: the answer takes the place of the words above the form", async () => {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly onSee: (seen: { isIntersecting: boolean }[]) => void,
      ) {}
      observe = () => this.onSee([{ isIntersecting: true }]);
      disconnect = () => undefined;
    },
  );
  join.mockResolvedValue({ error: null });
  const host = document.body.appendChild(document.createElement("div"));
  await act(async () =>
    createRoot(host).render(
      <LazyWaitlistForm
        intro={<h1>{"intro"}</h1>}
        heardFrom={{ label: "", placeholder: "", items: [] }}
      />,
    ),
  );
  await vi.waitFor(() =>
    expect(host.querySelector('[type="submit"]')).not.toBeNull(),
  );
  expect(host.querySelector("h1")?.textContent).toBe("intro");

  await act(async () =>
    host.querySelector<HTMLButtonElement>('[type="submit"]')?.click(),
  );
  const titles = [...host.querySelectorAll("h1")].map((h) => h.textContent);
  expect(titles).toEqual(["marketing:waitlist.form.success.title"]);
});

it.each(FORMS)("%s: leaves focus on the button on failure", async (_, form) => {
  join.mockResolvedValue({ error: "failed" });
  const host = await send(form);
  expect(document.activeElement).toBe(host.querySelector('[type="submit"]'));
});
