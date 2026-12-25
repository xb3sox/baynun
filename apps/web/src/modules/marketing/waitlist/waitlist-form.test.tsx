// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { WaitlistForm } from "./waitlist-form";

const { join } = vi.hoisted(() => ({
  join: vi.fn<() => Promise<{ error: string | null }>>(),
}));

vi.mock("./actions", () => ({ joinWaitlistAction: join }));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
vi.mock("@workspace/i18n", () => ({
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

const send = async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () =>
    createRoot(host).render(
      <WaitlistForm heardFrom={{ label: "", placeholder: "", items: [] }} />,
    ),
  );
  const button = host.querySelector<HTMLButtonElement>('[type="submit"]');
  button?.focus();
  expect(document.activeElement).toBe(button);
  await act(async () => button?.click());
  return host;
};

it("moves focus to the message once the form is sent", async () => {
  join.mockResolvedValue({ error: null });
  const host = await send();
  const message = host.querySelector('[data-testid="waitlist-success"]');
  expect(message).not.toBeNull();
  expect(document.activeElement).toBe(message);
});

it("leaves focus on the button when sending fails", async () => {
  join.mockResolvedValue({ error: "failed" });
  const host = await send();
  expect(document.activeElement).toBe(host.querySelector('[type="submit"]'));
});
