// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ContactForm } from "./contact-form";
import { contactPath } from "./utils/about";

import type { Root } from "react-dom/client";

const { send, addToast } = vi.hoisted(() => ({
  send: vi.fn<() => Promise<{ error: string | null }>>(),
  addToast: vi.fn<(toast: { title: string }) => void>(),
}));

// Nothing is ever sent from here.
vi.mock("./actions", () => ({ sendContactForm: send }));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: addToast } }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "ar" },
  }),
}));

let root: Root;
let host: HTMLElement;

const type = (name: string, value: string) => {
  const field = host.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  const prototype =
    field.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const fillAndSend = async () => {
  await act(async () => {
    type("name", "Noura");
    type("email", "noura@shop.test");
    type("message", "I have a question about the Growth plan.");
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[type="submit"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
};

const messageField = () =>
  host.querySelector<HTMLTextAreaElement>('[name="message"]')!;

/** Opens the page anew, from a link that says what the message is about. */
const openFrom = async (search: string) => {
  await act(async () => root.unmount());
  window.history.replaceState(null, "", `/en/contact${search}`);
  root = createRoot(host);
  await act(async () => root.render(<ContactForm />));
};

beforeEach(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<ContactForm />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
});

it.each(["starter", "growth", "founding"] as const)(
  "starts the message with what the link was about: %s",
  async (about) => {
    await openFrom(contactPath(about).replace(/^[^?]*/, ""));
    expect(messageField().value).toBe(`contact.form.about.${about}\n`);

    send.mockResolvedValue({ error: null });
    await fillAndSend();
    await act(async () => host.querySelector("button")!.click());
    expect(messageField().value).toBe("");
  },
);

it.each(["", "?about=", "?about=free", "?about=Call%20this%20number"])(
  "puts nothing else from the address in the message: %s",
  async (search) => {
    await openFrom(search);
    expect(messageField().value).toBe("");
  },
);

it("says in place that the message arrived, then offers an empty form", async () => {
  send.mockResolvedValue({ error: null });
  await fillAndSend();

  expect(send).toHaveBeenCalledOnce();
  expect(host.querySelector("form")).toBeNull();
  expect(host.textContent).toContain("contact.form.success.title");
  expect(document.activeElement?.getAttribute("role")).toBe("status");

  await act(async () => host.querySelector("button")!.click());
  const name = host.querySelector<HTMLInputElement>('[name="name"]')!;
  expect(name.value).toBe("");
  // The form library moves the focus a moment later.
  await vi.waitFor(() => expect(document.activeElement).toBe(name));
});

it.each([
  [
    "the server refuses",
    () => Promise.resolve({ error: "Too many" }),
    "Too many",
  ],
  [
    "the connection drops",
    () => Promise.reject(new Error("offline")),
    "error.general",
  ],
])("keeps what was written when %s", async (_, answer, title) => {
  send.mockImplementation(answer);
  await fillAndSend();

  expect(addToast).toHaveBeenCalledWith({ title, type: "error" });
  expect(
    host.querySelector<HTMLTextAreaElement>('[name="message"]')!.value,
  ).toContain("Growth");
  // Sending disabled the button, which drops the focus.
  expect(document.activeElement).toBe(host.querySelector('[type="submit"]'));
});

it("asks for a missing field and sends nothing", async () => {
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[type="submit"]')!.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  expect(send).not.toHaveBeenCalled();
  const name = host.querySelector('[name="name"]')!;
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(name.getAttribute("aria-describedby")!),
  ).not.toBeNull();
});
