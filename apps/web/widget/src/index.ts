/**
 * Baynun chat widget. Embed contract (unchanged since PR #169):
 *   <script src="https://APP/widget.js" data-agent-id="AGENT_ID" defer></script>
 * Optional: data-lang="ar|en", data-theme="light|dark|auto", data-host="https://APP".
 * Build: `pnpm widget:build` (see ../README.md). Do not edit public/widget.js.
 */
import { choicesOf, currentChoices, fillChoices } from "./choices";
import { isHexColor, textOn, toTheme } from "./color";
import { withDeadline } from "./deadline";
import { h } from "./dom";
import { fillFollowUps, followUpsOf, visibleFollowUps } from "./followups";
import { createWriteClock, handlingOf } from "./handoff";
import { dirOf, resolveLang, STRINGS } from "./i18n";
import { isIdentityMismatch, trackIdentity } from "./identity";
import { renderMarkdown } from "./markdown";
import { checkPre, preErrorOf, preFieldsOf } from "./prechat";
import { currentQuickReplies, quickRepliesOf } from "./quick-replies";
import { isCountryBlocked } from "./region";
import {
  clearSession,
  getStore,
  getVisitorId,
  readSession,
  SESSION_TTL_MS,
  writeSession,
} from "./session";
import { sourcePills, sourceRefs } from "./sources";
import { createSseParser } from "./sse";
import { findAnswer, storedRetry } from "./turn";
import { canCall, newCallId, startVoiceCall, turnFailure } from "./voice";

import type { Choices } from "./choices";
import type { Handling } from "./handoff";
import type { Lang, Strings } from "./i18n";
import type { IdentityInput } from "./identity";
import type { PreError, PreKey, PreValues } from "./prechat";
import type { QuickReply } from "./quick-replies";
import type { StoredSession } from "./session";
import type { SourceRef } from "./sources";
import type { CallError, CallState } from "./voice";

declare const __WIDGET_CSS__: string;

interface EmbedConfig {
  agentId?: string;
  host?: string;
  lang?: string;
  theme?: string;
  /** Signed website user (#514): `{ userId, signature }` from the site's server. */
  identity?: IdentityInput;
}

interface PublicAgent {
  name?: unknown;
  branding?: {
    primaryColor?: unknown;
    avatarUrl?: unknown;
    position?: unknown;
    theme?: unknown;
    showPoweredBy?: unknown;
  };
  suggestedPrompts?: unknown;
  preChatForm?: unknown;
  /** Web calls are on (issue #527): speech providers and plan minutes. */
  voice?: unknown;
}

interface ServerMessage {
  id?: unknown;
  senderType?: unknown;
  content?: unknown;
  sources?: unknown;
  replyTo?: unknown;
  buttons?: unknown;
  interactive?: unknown;
  suggestions?: unknown;
}

type Role = "user" | "assistant" | "human";
type Csat = "up" | "down";

interface Msg {
  id?: string;
  role: Role;
  text: string;
  sources?: SourceRef[];
  el?: HTMLElement;
  /** For a local user turn: the id the server stored it under. */
  storedId?: string;
  /** For a stored reply: the visitor message it answers. */
  replyTo?: string | null;
  /** A reply's quick replies: a flow's (#494) or the AI's (#510). */
  buttons?: QuickReply[];
  /** An AI reply's list or cards (issue #510), shown instead of buttons. */
  choices?: Choices | null;
  /** For a stored AI answer: follow-up replies to offer (issue #101). */
  suggestions?: string[];
}

type ErrorKind = "network" | "rate" | "unavailable" | "region" | "generic";

/** A history read that takes longer is abandoned, so the sync queue moves on. */
const HISTORY_READ_TIMEOUT_MS = 10_000;

// Must match PUBLIC_MESSAGE_MAX_CHARS in packages/api chat/service.ts.
const MAX_CHARS = 4000;
const COUNTER_FROM = 3600;
const POLL_MIN_MS = 5000;
/** A closed chat waiting on a person asks at most once a minute (#1025). */
const CLOSED_POLL_MAX_MS = 60_000;
/** After this long on one page, the closed chat asks every 5 minutes. */
const LONG_WAIT_MS = 3_600_000;
const LONG_WAIT_POLL_MS = 300_000;
const SVG_NS = "http://www.w3.org/2000/svg";

declare global {
  interface Window {
    BaynunWidgetConfig?: EmbedConfig;
    __baynunWidget?: boolean;
    /** Public API (#514): `reset()` on login or logout of the site's user. */
    BaynunWidget?: { reset: () => void };
  }
}

// ── DOM helpers ──
const icon = (d: string, cls = "") => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (cls) svg.setAttribute("class", cls);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  svg.appendChild(path);
  return svg;
};
const X_PATH = "M18 6 6 18M6 6l12 12";
/** The Baynun mark ("Rotational Relay", docs/BRAND.md): its two arms, one colour, for the footer. */
const MARK_PATHS = [
  "M14.2 46A36 36 0 0 1 64 16.9V26h14v20H56V33a18 18 0 0 0-23.5 13Z",
  "M85.8 54A36 36 0 0 1 36 83.1V74H22V54h22v13a18 18 0 0 0 23.5-13Z",
];
const mark = () => {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "10 10 80 80");
  svg.setAttribute("aria-hidden", "true");
  for (const d of MARK_PATHS) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
};
const PHONE_PATH =
  "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2Z";
const BOOK_PATH = "M4 19V5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0 0 4h14";
const THUMB_PATH =
  "M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z";

const isSmall = () => window.matchMedia("(max-width: 480px)").matches;

const script = document.currentScript as HTMLScriptElement | null;

function boot() {
  if (window.__baynunWidget) return;
  const embed = window.BaynunWidgetConfig ?? {};
  const attr = (name: string) =>
    script?.getAttribute(`data-${name}`) ?? undefined;
  const configuredId = attr("agent-id") ?? embed.agentId;
  if (!configuredId) return;
  const agentId: string = configuredId;
  window.__baynunWidget = true;
  // Set once the panel logic exists; before that there is nothing to drop.
  let resetVisitor: (() => void) | null = null;
  window.BaynunWidget = {
    reset: () => resetVisitor?.(),
  };

  let scriptOrigin = "";
  try {
    scriptOrigin = script?.src ? new URL(script.src).origin : "";
  } catch {
    scriptOrigin = "";
  }
  const host = (
    attr("host") ??
    embed.host ??
    (scriptOrigin || window.location.origin)
  ).replace(/\/+$/, "");
  const api = `${host}/api/widget/${encodeURIComponent(agentId)}`;
  // Read live: the site may log in, out or switch users without a reload.
  const identity = trackIdentity(() => ({
    userId: attr("user-id") ?? window.BaynunWidgetConfig?.identity?.userId,
    signature:
      attr("user-signature") ?? window.BaynunWidgetConfig?.identity?.signature,
  }));

  const start = () => {
    const run = () => void loadConfig();
    if ("requestIdleCallback" in window) {
      window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      setTimeout(run, 1);
    }
  };

  async function loadConfig() {
    try {
      const res = await fetch(`${api}/config`, { credentials: "omit" });
      if (!res.ok) return;
      const data = (await res.json()) as { agent?: PublicAgent } | null;
      // Fail closed: a disallowed origin or inactive agent shows nothing.
      if (data?.agent) mount(data.agent);
    } catch {
      // Network failure: stay invisible.
    }
  }

  function mount(agent: PublicAgent) {
    const lang: Lang = resolveLang({
      configured: attr("lang") ?? embed.lang,
      hostLang: document.documentElement.lang,
      browser: navigator.languages,
    });
    const t: Strings = STRINGS[lang];
    // Latin digits in Arabic too (BRAND §7.2); Safari would pick Arabic-Indic.
    const nf = new Intl.NumberFormat(lang, { numberingSystem: "latn" });
    const store = getStore();
    const branding = agent.branding ?? {};
    const name =
      typeof agent.name === "string" && agent.name.trim()
        ? agent.name.trim()
        : t.title;
    const prompts = Array.isArray(agent.suggestedPrompts)
      ? agent.suggestedPrompts
          .filter((p): p is string => typeof p === "string" && !!p.trim())
          .slice(0, 6)
      : [];
    // `let`: the server's 422 carries the owner's current form.
    let preFields = preFieldsOf(agent.preChatForm);
    /** Pre-chat answers: in memory only, sent until the server stores them. */
    let pre: PreValues | null = null;
    let preStored = false;
    /** A message the server refused for a form field, resent after the form. */
    let held: { text: string; msg?: Msg } | null = null;

    let session: StoredSession | null = readSession(store, agentId, Date.now());
    let messages: Msg[] = [];
    let lastId: string | null = null;
    let isOpen = false;
    let busy = false;
    let syncQueue: Promise<unknown> = Promise.resolve();
    let handling: Handling = "ai";
    /** The visitor's rating of the resolved conversation, as stored. */
    let csat: Csat | null = null;
    /** One rating request at a time, so the last click is the stored one. */
    let csatBusy = false;
    const csatClock = createWriteClock();
    /** Orders status reads against the visitor's own handoff request. */
    const statusClock = createWriteClock();
    let expired = false;
    let historyLoaded = false;
    let pollDelay = POLL_MIN_MS;
    let pollingSince = 0;
    /** Times the chat was opened: an older count is out of date. */
    let opens = 0;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    /** Staff replies the visitor has not seen, marked on the closed launcher. */
    let unread = 0;
    /**
     * Whether the closed chat still asks for them: once after a page load or
     * a close, then only while a person is asked for or answering.
     */
    let watching = !!session;
    let built = false;
    /** The call button shows only where voice is on and the browser can record. */
    const voiceOn = agent.voice === true && canCall();
    let call: { end: () => void } | null = null;
    /** The live call's id: its plan minutes are billed under it (#755). */
    let callId = "";

    // ── Shell: host element, shadow root, launcher ──
    document.getElementById("baynun-widget-root")?.remove();
    const hostEl = h("div", "", { id: "baynun-widget-root" });
    // Open root: assistive tech and automated tests can reach inside; isolation
    // comes from the shadow boundary itself, not from hiding the tree.
    const shadow = hostEl.attachShadow({ mode: "open" });
    if (
      "adoptedStyleSheets" in Document.prototype &&
      "replaceSync" in CSSStyleSheet.prototype
    ) {
      // Constructed stylesheet: not an inline <style>, so strict CSPs allow it.
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(__WIDGET_CSS__);
      shadow.adoptedStyleSheets = [sheet];
    } else {
      shadow.appendChild(h("style", "", {}, __WIDGET_CSS__));
    }

    const root = h(
      "div",
      `w${branding.position === "bottom-left" ? " start" : ""}`,
      {
        dir: dirOf(lang),
        lang,
        "data-t": toTheme(attr("theme"), embed.theme, branding.theme),
      },
    );
    if (isHexColor(branding.primaryColor)) {
      root.style.setProperty("--p", branding.primaryColor);
      root.style.setProperty("--op", textOn(branding.primaryColor));
    }

    const launcher = h("button", "launcher", {
      type: "button",
      "aria-expanded": "false",
      "aria-controls": "w-panel",
      "aria-label": t.open,
    });
    launcher.append(
      icon("M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z", "ic"),
      icon(X_PATH, "ix"),
    );
    // The number is for the eye; the button's name says what it counts.
    const badge = h("span", "new", { "aria-hidden": "true" });
    badge.hidden = true;
    launcher.append(badge);
    const note = h("div", "sr", { role: "status" });
    launcher.addEventListener("click", () => (isOpen ? close() : open()));
    root.append(launcher, note);
    shadow.appendChild(root);
    document.body.appendChild(hostEl);

    // ── Panel (built on first open) ──
    let panel: HTMLElement;
    let banner: HTMLElement;
    let log: HTMLElement;
    let typing: HTMLElement;
    let chips: HTMLElement | null = null;
    /** The latest reply's quick replies, under it in the log. */
    let quick: HTMLElement;
    /** Or its list or cards (issue #510), in the same place. */
    let picks: HTMLElement;
    /** Follow-up replies under the newest AI answer (issue #101). */
    let follow: HTMLElement;
    let errRow: HTMLElement;
    let errText: HTMLElement;
    let retryBtn: HTMLButtonElement;
    let input: HTMLTextAreaElement;
    let sendBtn: HTMLButtonElement;
    let counter: HTMLElement;
    let live: HTMLElement;
    let csatBox: HTMLElement;
    let csatText: HTMLElement;
    let humanBtn: HTMLButtonElement;
    let callBtn: HTMLButtonElement | null = null;
    let callBar: HTMLElement;
    let callText: HTMLElement;
    let humanBusy = false;
    const rateBtns: HTMLButtonElement[] = [];
    let retryAction: (() => void) | null = null;
    let composer: HTMLFormElement;
    let preForm: HTMLFormElement | null = null;
    const preInputs: Partial<Record<PreKey, HTMLInputElement>> = {};
    const preErrs: Partial<Record<PreKey, HTMLElement>> = {};

    /** Bumped when the site's user changes: stale retries check it. */
    let visitorGen = 0;
    /** The in-flight turn's request, aborted when the site's user changes. */
    let sendAbort: AbortController | null = null;
    const needsPre = () => {
      // First: a changed site user clears `pre` (see forgetVisitor).
      const live = liveSession();
      return preFields.length > 0 && !pre && !live;
    };

    function buildPre(): HTMLFormElement {
      const f = h("form", "pre", {
        novalidate: "",
        "aria-labelledby": "w-pre-t",
      });
      f.appendChild(h("p", "pre-t", { id: "w-pre-t" }, t.preIntro));
      for (const { key, required } of preFields) {
        const id = `w-pre-${key}`;
        const label = h("label", "", { for: id }, t[`pre_${key}`]);
        if (!required) label.appendChild(h("span", "opt", {}, t.preOptional));
        const field = h("input", "field", {
          id,
          name: key,
          type: key === "email" ? "email" : key === "phone" ? "tel" : "text",
          autocomplete: key === "phone" ? "tel" : key,
          dir: key === "name" ? "auto" : "ltr",
          maxlength: key === "email" ? "254" : key === "phone" ? "40" : "120",
          ...(key === "name"
            ? {}
            : { inputmode: key === "phone" ? "tel" : "email" }),
          ...(required ? { required: "", "aria-required": "true" } : {}),
        });
        const err = h("p", "ferr", { id: `${id}-e` });
        err.hidden = true;
        // A rebuilt form (a field added) keeps what was typed.
        field.value = preInputs[key]?.value ?? "";
        field.addEventListener("input", () => setPreError(key, null));
        preInputs[key] = field;
        preErrs[key] = err;
        f.append(label, field, err);
      }
      const consent = h("p", "consent", {}, `${t.preConsent} `);
      consent.appendChild(
        h(
          "a",
          "",
          {
            href: `${host}/${lang}/docs/privacy-and-data`,
            target: "_blank",
            rel: "noopener noreferrer",
          },
          t.prePrivacy,
        ),
      );
      f.append(consent, h("button", "go", { type: "submit" }, t.preStart));
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        submitPre();
      });
      return f;
    }

    function setPreError(key: PreKey, error: PreError | null) {
      const field = preInputs[key];
      const err = preErrs[key];
      if (!field || !err) return;
      err.hidden = !error;
      err.textContent = error
        ? error === "required"
          ? t[`pre_${key}_req`]
          : t[`pre_${key}_bad`]
        : "";
      if (error) {
        field.setAttribute("aria-invalid", "true");
        field.setAttribute("aria-describedby", err.id);
      } else {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-describedby");
      }
    }

    /** Marks each problem; focuses (and announces) the first one. */
    function showPreErrors(errors: Partial<Record<PreKey, PreError>>) {
      let first: PreKey | null = null;
      for (const { key } of preFields) {
        setPreError(key, errors[key] ?? null);
        if (errors[key] && !first) first = key;
      }
      if (!first) return false;
      preInputs[first]?.focus();
      live.textContent = "";
      const message = preErrs[first]?.textContent ?? "";
      setTimeout(() => {
        live.textContent = message;
      }, 50);
      return true;
    }

    function submitPre() {
      const values: PreValues = {};
      for (const { key } of preFields) {
        const v = preInputs[key]?.value.trim();
        if (v) values[key] = v;
      }
      if (preFields.length > 0 && showPreErrors(checkPre(preFields, values))) {
        return;
      }
      pre = values;
      preStored = false;
      updateView();
      input.focus();
      const again = held;
      held = null;
      if (again) void send(again.text, again.msg);
    }

    /** The form until the visitor answers it, then the conversation. */
    function updateView() {
      if (!built) return;
      const form = needsPre();
      if (form && !preForm) {
        preForm = buildPre();
        panel.insertBefore(preForm, log);
      }
      if (preForm) preForm.hidden = !form;
      log.hidden = form;
      composer.hidden = form;
      if (chips) chips.hidden = form || messages.length > 0;
      renderFollowUps();
    }

    function renderFollowUps() {
      if (!built) return;
      const list = needsPre()
        ? []
        : visibleFollowUps(messages.at(-1), { handling, busy });
      fillFollowUps(document, follow, list, (text) => {
        // The chip goes away with the turn: keep focus in the dialog.
        input.focus();
        void send(text);
      });
    }

    function build() {
      built = true;
      panel = h("section", "panel", {
        id: "w-panel",
        role: "dialog",
        "aria-labelledby": "w-title",
      });
      panel.hidden = true;

      const head = h("header", "head");
      const titles = h("div");
      titles.append(
        h("h2", "title", { id: "w-title", dir: "auto" }, name),
        h("p", "sub", {}, t.sub),
      );
      const closeBtn = h("button", "close", {
        type: "button",
        "aria-label": t.close,
      });
      closeBtn.appendChild(icon(X_PATH));
      closeBtn.addEventListener("click", close);
      if (voiceOn) {
        callBtn = h("button", "close call-btn", {
          type: "button",
          "aria-label": t.call,
          "aria-pressed": "false",
        });
        callBtn.appendChild(icon(PHONE_PATH));
        callBtn.addEventListener("click", () =>
          call ? endCall() : beginCall(),
        );
      }
      const logo = branding.avatarUrl;
      if (typeof logo === "string" && /^https?:\/\//i.test(logo)) {
        // Decorative: the agent name next to it is the accessible title.
        head.append(
          h("img", "logo", {
            src: logo,
            alt: "",
            referrerpolicy: "no-referrer",
          }),
        );
      }
      head.append(titles);
      if (callBtn) head.append(callBtn);
      head.append(closeBtn);

      banner = h("div", "banner", { role: "status" });
      log = h("div", "log", {
        tabindex: "0",
        role: "region",
        "aria-label": t.log,
      });
      const greet = h("div", "msg greet");
      greet.appendChild(h("p", "", { dir: "auto" }, t.greeting));
      // Visual only: the finished reply is announced once through `live`.
      typing = h("div", "msg typing", { "aria-hidden": "true" });
      typing.append(h("i"), h("i"), h("i"));
      typing.hidden = true;
      quick = h("div", "chips quick", { role: "group", "aria-label": t.quick });
      quick.hidden = true;
      picks = h("div", "picks");
      picks.hidden = true;
      log.append(greet, quick, picks, typing);

      if (prompts.length) {
        chips = h("div", "chips");
        for (const prompt of prompts) {
          const chip = h(
            "button",
            "chip",
            { type: "button", dir: "auto" },
            prompt,
          );
          chip.addEventListener("click", () => void send(prompt));
          chips.appendChild(chip);
        }
      }

      follow = h("div", "chips", { role: "group", "aria-label": t.followUps });
      follow.hidden = true;

      errRow = h("div", "err", { role: "alert" });
      errText = h("span");
      retryBtn = h("button", "retry", { type: "button" }, t.retry);
      retryBtn.addEventListener("click", () => {
        // The error row hides while retrying: keep focus inside the dialog.
        input.focus();
        retryAction?.();
      });
      errRow.append(errText, retryBtn);
      errRow.hidden = true;

      composer = h("form", "form");
      input = h("textarea", "input", {
        rows: "1",
        dir: "auto",
        "aria-label": t.input,
        "aria-describedby": "w-count",
        placeholder: t.placeholder,
      });
      sendBtn = h("button", "send", { type: "submit", "aria-label": t.send });
      sendBtn.appendChild(icon("M5 12h14M13 6l6 6-6 6"));
      composer.append(input, sendBtn);
      counter = h("div", "count", { id: "w-count" });
      counter.hidden = true;

      input.addEventListener("input", onInput);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          composer.requestSubmit();
        }
      });
      composer.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text || text.length > MAX_CHARS || busy) return;
        input.value = "";
        onInput();
        void send(text);
      });

      // Shown once the team resolves the conversation.
      csatBox = h("div", "csat", {
        role: "group",
        "aria-labelledby": "w-csat",
      });
      csatText = h("p", "", { id: "w-csat" });
      csatBox.appendChild(csatText);
      for (const rating of ["up", "down"] as const) {
        const btn = h("button", `rate ${rating}`, {
          type: "button",
          "aria-pressed": "false",
          "data-r": rating,
        });
        btn.append(
          icon(THUMB_PATH),
          h("span", "", {}, rating === "up" ? t.csatUp : t.csatDown),
        );
        btn.addEventListener("click", () => void sendCsat(rating));
        rateBtns.push(btn);
        csatBox.appendChild(btn);
      }

      // Ask for a person (#239): the same escalate call as the hosted chat.
      humanBtn = h("button", "ask-human", { type: "button" }, t.human);
      humanBtn.addEventListener("click", () => void askForHuman());

      // The call's status and hang-up (issue #527).
      callBar = h("div", "call");
      callText = h("span", "", { role: "status" });
      const hangUp = h("button", "retry", { type: "button" }, t.endCall);
      hangUp.addEventListener("click", () => endCall());
      callBar.append(callText, hangUp);
      callBar.hidden = true;

      live = h("div", "sr", { "aria-live": "polite" });
      panel.append(head, banner, log);
      if (chips) panel.appendChild(chips);
      panel.append(
        follow,
        csatBox,
        errRow,
        humanBtn,
        callBar,
        composer,
        counter,
      );
      if (branding.showPoweredBy !== false) {
        const foot = h("div", "foot", {}, t.powered);
        foot.prepend(mark());
        panel.appendChild(foot);
      }
      panel.appendChild(live);
      panel.addEventListener("keydown", trapFocus);
      root.insertBefore(panel, launcher);
      updateBanner();
      updateView();
      onInput();
    }

    function open() {
      if (!built) build();
      isOpen = true;
      opens += 1;
      panel.hidden = false;
      panel.setAttribute("aria-modal", String(isSmall()));
      root.classList.add("open");
      launcher.setAttribute("aria-expanded", "true");
      onInput();
      updateView();
      if (needsPre()) preInputs[preFields[0]?.key ?? "name"]?.focus();
      else input.focus();
      if (session && (!historyLoaded || unread)) void sync();
      setUnread(0);
      schedulePoll(true);
    }

    function setUnread(count: number) {
      const shown = nf.format(count);
      const text = `${t.unread}: ${shown}`;
      // Said once per new reply, not on every poll.
      if (count > unread) note.textContent = text;
      else if (!count) note.textContent = "";
      unread = count;
      badge.hidden = !count;
      badge.textContent = shown;
      launcher.setAttribute(
        "aria-label",
        isOpen ? t.close : count ? `${t.open}. ${text}` : t.open,
      );
    }

    function close() {
      if (!isOpen) return;
      endCall();
      isOpen = false;
      panel.hidden = true;
      root.classList.remove("open");
      launcher.setAttribute("aria-expanded", "false");
      setUnread(0);
      watching = !!session;
      schedulePoll(true);
      launcher.focus();
    }

    function trapFocus(e: KeyboardEvent) {
      if (e.key !== "Tab" || !isSmall()) return;
      const items = [
        ...panel.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input,textarea,a[href],[tabindex='0']",
        ),
      ].filter((el) => !el.closest("[hidden]"));
      const first = items[0];
      const last = items.at(-1);
      const active = shadow.activeElement;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first?.focus();
      }
    }

    // Leaving the page hangs up, so the call stops billing.
    window.addEventListener("pagehide", () => {
      if (call) endCall();
    });

    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isOpen) {
        e.stopPropagation();
        close();
      }
    });

    // ── State → UI ──
    function onInput() {
      const len = input.value.trim().length;
      const over = len > MAX_CHARS;
      counter.hidden = len < COUNTER_FROM;
      counter.className = over ? "count over" : "count";
      counter.textContent = `${over ? `${t.tooLong} ` : ""}${nf.format(len)} / ${nf.format(MAX_CHARS)}`;
      sendBtn.disabled = busy || over || len === 0;
      // Grow with the text up to the CSS max-height, then scroll.
      input.style.height = "auto";
      const wanted = input.scrollHeight + 2;
      input.style.height = `${Math.min(wanted, 128)}px`;
      input.style.overflowY = wanted > 128 ? "auto" : "hidden";
    }

    function updateBanner() {
      if (!built) return;
      const text = navigator.onLine
        ? handling === "waiting"
          ? t.waiting
          : handling === "human"
            ? t.handoff
            : expired
              ? t.expired
              : ""
        : t.offline;
      banner.textContent = text;
      banner.hidden = !text;
      csatBox.hidden = handling !== "resolved";
      // Needs a conversation to hand over, and none already handed over.
      // Only once the server has said who handles it (a restored session
      // starts as "ai" until its history read lands).
      humanBtn.hidden = handling !== "ai" || !session || !historyLoaded;
      humanBtn.disabled = humanBusy;
      humanBtn.textContent = humanBusy ? t.humanBusy : t.human;
      csatText.textContent = csat ? t.csatThanks : t.csatAsk;
      for (const btn of rateBtns) {
        btn.setAttribute("aria-pressed", String(btn.dataset.r === csat));
      }
      renderFollowUps();
    }

    /** `text`: the server's own (localized) words for the failure. */
    function showError(
      kind: ErrorKind | null,
      action?: () => void,
      text?: string,
    ) {
      retryAction = action ?? null;
      errRow.hidden = !kind;
      retryBtn.hidden = !action;
      errText.textContent = kind ? (text ?? t[kind]) : "";
    }

    function scrollDown() {
      log.scrollTop = log.scrollHeight;
    }

    /** Choices under the latest AI reply; gone once the visitor answers. */
    function updateQuickReplies() {
      if (!built) return;
      const rich = currentChoices(messages, busy);
      const buttons = busy || rich ? [] : currentQuickReplies(messages);
      fillChoices(
        document,
        picks,
        rich,
        (label) => {
          // The choices go away with the turn: keep focus in the dialog.
          input.focus();
          void send(label);
        },
        { group: t.quick, view: t.view },
      );
      quick.textContent = "";
      quick.hidden = buttons.length === 0;
      for (const button of buttons) {
        const btn = h(
          "button",
          "chip",
          { type: "button", dir: "auto" },
          button.label,
        );
        btn.addEventListener("click", () => void send(button.label));
        quick.appendChild(btn);
      }
      // Always right after the newest message.
      log.insertBefore(quick, typing);
      log.insertBefore(picks, typing);
    }

    function render(msg: Msg) {
      if (!msg.el) {
        msg.el = h("div", `msg ${msg.role}`);
        log.insertBefore(msg.el, quick);
      }
      const el = msg.el;
      el.textContent = "";
      if (msg.role === "user") {
        el.appendChild(h("p", "", { dir: "auto" }, msg.text));
      } else {
        if (msg.role === "human") el.appendChild(h("span", "who", {}, t.team));
        el.appendChild(renderMarkdown(document, msg.text));
        if (msg.sources?.length) {
          el.appendChild(
            sourcePills(msg.sources, t.sources, () => icon(BOOK_PATH)),
          );
        }
      }
      scrollDown();
    }

    function add(msg: Msg) {
      messages.push(msg);
      if (chips) chips.hidden = true;
      render(msg);
      updateQuickReplies();
      renderFollowUps();
      return msg;
    }

    function announce(list: Msg[]) {
      // Once per completed message, never per streamed token. Rendered text,
      // so markdown markers are not read out.
      const text = list
        .map((msg) => {
          const body = renderMarkdown(document, msg.text).textContent ?? "";
          return msg.role === "human" ? `${t.team}: ${body}` : body;
        })
        .join(" ");
      if (!text) return;
      live.textContent = "";
      setTimeout(() => {
        live.textContent = text;
      }, 50);
    }

    function setBusy(value: boolean) {
      busy = value;
      typing.hidden = !value;
      updateQuickReplies();
      if (value) scrollDown();
      onInput();
      renderFollowUps();
    }

    function saveSession(res: Response) {
      const conversationId = res.headers.get("X-Conversation-Id");
      const token = res.headers.get("X-Visitor-Token") ?? session?.token;
      if (conversationId && token) {
        session = writeSession(
          store,
          agentId,
          { conversationId, token },
          Date.now(),
        );
        // Closed mid-turn: that turn may have asked for a person.
        watching = true;
      }
      // A handoff happened on this turn; the next read says who owns it now.
      if (res.headers.get("X-Escalated") === "true" && handling === "ai") {
        handling = "waiting";
      }
      updateBanner();
    }

    /** The stored session, unless it idled past the TTL while the tab stayed open. */
    function liveSession() {
      // Another (or no) signed-in user now: never send or show the old one's.
      if (identity.refresh()) forgetVisitor();
      if (session && Date.now() - session.savedAt >= SESSION_TTL_MS) expire();
      return session;
    }

    function expire() {
      clearSession(store, agentId);
      // A new conversation gets the answers again.
      preStored = false;
      session = null;
      lastId = null;
      handling = "ai";
      csat = null;
      expired = true;
      clearTimeout(pollTimer);
      setUnread(0);
      for (const msg of messages) msg.el?.remove();
      messages = [];
      updateQuickReplies();
      updateBanner();
    }

    /**
     * The site's user changed (#514): drop everything that was theirs, the
     * conversation and the pre-chat answers, typed fields and held turn too.
     */
    /** Runs `action` only if the site's user is still the one it was made for. */
    function retryAs(gen: number, action: () => void) {
      return () => {
        liveSession();
        if (gen === visitorGen) action();
      };
    }

    // The documented login/logout step: drop the previous user now, then
    // use whatever identity the site set.
    resetVisitor = () => {
      identity.refresh();
      forgetVisitor();
    };

    function forgetVisitor() {
      visitorGen += 1;
      // The previous user's call ends: their words never become B's turns.
      endCall();
      // Their turn still in flight is aborted, and the widget is free again.
      sendAbort?.abort();
      sendAbort = null;
      if (busy) setBusy(false);
      // Their pending rating or handoff request no longer blocks the next user.
      csatBusy = false;
      humanBusy = false;
      // Also with no session yet (a first message that failed): the old
      // user's messages leave the screen either way. Not "expired" for B.
      expire();
      expired = false;
      pre = null;
      held = null;
      preForm?.remove();
      preForm = null;
      for (const key of Object.keys(preInputs) as PreKey[]) {
        delete preInputs[key];
      }
      // A retry or an unsent draft left by the previous user must not be
      // sent as the next.
      if (errRow) showError(null);
      if (input) {
        input.value = "";
        onInput();
      }
      updateView();
    }

    // ── Server sync: history on open, ids/citations after a reply, staff
    // replies while open, their number while closed ──
    /**
     * Appends stored messages after the cursor; returns the ones added, or
     * null. Calls run one after another, so a caller waits for any read
     * already in flight (history on open, a poll) and then sees its result.
     */
    function sync(quiet = false): Promise<Msg[] | null> {
      const run = syncQueue.then(() => syncOnce(quiet));
      syncQueue = run.catch(() => null);
      return run;
    }

    async function syncOnce(quiet: boolean): Promise<Msg[] | null> {
      const current = liveSession();
      if (!current || !navigator.onLine) return null;
      const readAt = csatClock.readStarted();
      const statusAt = statusClock.readStarted();
      try {
        const query = new URLSearchParams();
        if (lastId) query.set("afterMessageId", lastId);
        // A turn that ends after the panel closed: nobody is looking, so the
        // server must not record its staff replies as seen.
        if (!isOpen || document.hidden) query.set("seen", "0");
        // Headers and body both within the deadline (body buffered).
        const res = await withDeadline(
          HISTORY_READ_TIMEOUT_MS,
          async (signal) => {
            const raw = await fetch(
              `${api}/conversations/${encodeURIComponent(current.conversationId)}/messages?${query}`,
              {
                headers: {
                  "X-Visitor-Token": current.token,
                  ...identity.headers(),
                },
                credentials: "omit",
                signal,
              },
            );
            return new Response(await raw.text(), {
              status: raw.status,
              headers: raw.headers,
            });
          },
        );
        if (
          res.status === 401 ||
          res.status === 404 ||
          (await isIdentityMismatch(res))
        ) {
          // Only if these credentials are still stored: a send may have
          // replaced them while this read was in flight.
          if (session?.token === current.token) expire();
          return null;
        }
        if (!res.ok) return null;
        // The session changed while this read was in flight (a user switch
        // or a new conversation): its messages are not this visitor's.
        if (session?.conversationId !== current.conversationId) return null;
        // The server re-issues an ageing token on reads; an open, polling
        // widget is not idle, so the stored session restarts its clock too.
        const fresh = res.headers.get("X-Visitor-Token");
        if (fresh && session?.conversationId === current.conversationId) {
          session =
            writeSession(
              store,
              agentId,
              { conversationId: current.conversationId, token: fresh },
              Date.now(),
            ) ?? session;
        }
        const data = (await res.json()) as {
          status?: unknown;
          csat?: unknown;
          messages?: unknown;
        };
        const wasLoaded = historyLoaded;
        historyLoaded = true;
        // A read that started before the visitor asked for a person must not
        // put the AI status back on screen.
        if (statusClock.isCurrent(statusAt)) handling = handlingOf(data.status);
        if (csatClock.isCurrent(readAt)) {
          csat = data.csat === "up" || data.csat === "down" ? data.csat : null;
        }
        updateBanner();
        const incoming = (
          Array.isArray(data.messages) ? (data.messages as ServerMessage[]) : []
        ).filter(
          (m): m is ServerMessage & { id: string; content: string } =>
            typeof m.id === "string" && typeof m.content === "string",
        );
        const incomingIds = new Set(incoming.map((m) => m.id));
        // Text is only a display fallback for servers without the id header.
        const visitorTexts = new Set(
          incoming
            .filter((m) => m.senderType === "visitor")
            .map((m) => m.content),
        );
        const hasReply = incoming.some((m) => m.senderType !== "visitor");
        // A streamed reply that is not stored yet: keep the local copy, try later.
        if (
          !incoming.length ||
          (!hasReply && messages.some((m) => !m.id && m.role !== "user"))
        ) {
          return null;
        }
        // Replace local copies only with what this response confirms.
        messages = messages.filter((m) => {
          const confirmed =
            !m.id &&
            (m.role !== "user"
              ? hasReply
              : m.storedId
                ? incomingIds.has(m.storedId)
                : visitorTexts.has(m.text));
          if (confirmed) m.el?.remove();
          return !confirmed;
        });
        updateQuickReplies();
        const known = new Set(messages.map((m) => m.id));
        const added: Msg[] = [];
        for (const m of incoming) {
          lastId = m.id;
          if (known.has(m.id)) continue;
          const role: Role =
            m.senderType === "visitor"
              ? "user"
              : m.senderType === "human"
                ? "human"
                : "assistant";
          const sources = sourceRefs(m.sources, `${host}/${lang}`);
          const replyTo = typeof m.replyTo === "string" ? m.replyTo : null;
          const buttons = role === "assistant" ? quickRepliesOf(m.buttons) : [];
          const choices =
            role === "assistant" ? choicesOf(m.interactive) : null;
          added.push(
            add({
              id: m.id,
              role,
              text: m.content,
              sources,
              replyTo,
              buttons,
              choices,
              suggestions: followUpsOf(m.suggestions),
            }),
          );
        }
        // New replies (e.g. staff) found by polling; not the restored history.
        if (wasLoaded && !quiet) {
          announce(added.filter((m) => m.role !== "user"));
        }
        return added;
      } catch {
        return null;
      }
    }

    function schedulePoll(reset = false) {
      clearTimeout(pollTimer);
      if (reset) {
        pollDelay = POLL_MIN_MS;
        pollingSince = Date.now();
      }
      if (!session || document.hidden) return;
      if (!isOpen) {
        if (watching) pollTimer = setTimeout(() => void peek(), pollDelay);
        return;
      }
      pollTimer = setTimeout(async () => {
        if (!busy) {
          const added = await sync();
          pollDelay = added?.length
            ? POLL_MIN_MS
            : Math.min(
                pollDelay * 1.5,
                handling === "ai" || handling === "resolved" ? 30_000 : 10_000,
              );
        }
        schedulePoll();
      }, pollDelay);
    }

    /** The closed chat's poll: a count only, no history (issue #1025). */
    async function peek() {
      const current = liveSession();
      if (!current || !navigator.onLine) return;
      const openedAt = opens;
      const statusAt = statusClock.readStarted();
      try {
        const { code, data } = await withDeadline(
          HISTORY_READ_TIMEOUT_MS,
          async (signal) => {
            const res = await fetch(
              `${api}/conversations/${encodeURIComponent(current.conversationId)}/unread`,
              {
                headers: {
                  "X-Visitor-Token": current.token,
                  ...identity.headers(),
                },
                credentials: "omit",
                signal,
              },
            );
            return {
              code: res.status,
              data: res.ok
                ? ((await res.json()) as { status?: unknown; unread?: unknown })
                : null,
            };
          },
        );
        // Opened, or another conversation or user, while this was in flight.
        if (opens !== openedAt || session?.token !== current.token) return;
        if (data && statusClock.isCurrent(statusAt)) {
          handling = handlingOf(data.status);
          watching = handling === "waiting" || handling === "human";
          updateBanner();
          setUnread(typeof data.unread === "number" ? data.unread : 0);
        } else if (code >= 400 && code < 500 && code !== 429) {
          // Refused: opening the chat deals with the session.
          watching = false;
        }
      } catch {
        // Offline or too slow: try again later.
      }
      if (opens !== openedAt) return;
      pollDelay =
        Date.now() - pollingSince > LONG_WAIT_MS
          ? LONG_WAIT_POLL_MS
          : Math.min(pollDelay * 1.5, CLOSED_POLL_MAX_MS);
      schedulePoll();
    }

    schedulePoll(true);
    document.addEventListener("visibilitychange", () => {
      // Back on the tab: ask once, as after a page load.
      if (!document.hidden) watching = !!session;
      schedulePoll(true);
    });
    window.addEventListener("online", () => {
      updateBanner();
      schedulePoll(true);
    });
    window.addEventListener("offline", updateBanner);

    // ── Asking for a person ──
    // ── Web call (issue #527): talk in turns, replies spoken ──
    const CALL_TEXT: Record<CallState, string> = {
      starting: t.callStarting,
      listening: t.callListening,
      thinking: t.callThinking,
      speaking: t.callSpeaking,
    };
    const CALL_ERROR: Record<CallError, string> = {
      denied: t.micDenied,
      unavailable: t.micUnavailable,
      failed: t.callFailed,
      idle: t.callIdle,
      limit: t.callLimit,
      daily: t.callDailyLimit,
    };

    function setCallUi(active: boolean, text = "") {
      callBtn?.setAttribute("aria-pressed", String(active));
      callBtn?.setAttribute("aria-label", active ? t.endCall : t.call);
      callBar.hidden = !text;
      callText.textContent = text;
      // The hang-up button only while a call runs; an error stays readable.
      const hangUp = callBar.querySelector("button");
      if (hangUp) hangUp.hidden = !active;
    }

    function beginCall() {
      if (call) return;
      if (needsPre()) {
        // Details first, as for a typed message.
        preInputs[preFields[0]?.key ?? "name"]?.focus();
        return;
      }
      showError(null);
      const id = newCallId((b) => crypto.getRandomValues(b));
      callId = id;
      call = startVoiceCall({
        // Bound to this call: a turn left over from it never bills the next.
        transcribe: (audio) => transcribeTurn(id, audio),
        respond: (text) => speakTurn(id, text),
        onState: (state) => setCallUi(true, CALL_TEXT[state]),
        onError: (error) => {
          call = null;
          hangUp();
          setCallUi(false, CALL_ERROR[error]);
        },
      });
    }

    function endCall() {
      if (!call) return;
      call.end();
      call = null;
      hangUp();
      setCallUi(false);
    }

    /** Tells the server the call is over, so billing stops now. */
    function hangUp() {
      if (!callId) return;
      const url = `${api}/voice/calls/${callId}/end`;
      callId = "";
      // A beacon still goes out while the page unloads.
      if (!navigator.sendBeacon?.(url)) {
        void fetch(url, {
          method: "POST",
          credentials: "omit",
          keepalive: true,
        }).catch(() => undefined);
      }
    }

    async function transcribeTurn(id: string, audio: Blob): Promise<string> {
      const current = liveSession();
      const query = new URLSearchParams({ lang, callId: id });
      if (current) query.set("conversationId", current.conversationId);
      const res = await fetch(`${api}/voice/transcribe?${query}`, {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": audio.type || "application/octet-stream",
          ...(current
            ? { "X-Visitor-Token": current.token, ...identity.headers() }
            : {}),
        },
        body: audio,
      });
      if (!res.ok) throw await turnFailure(res);
      const data = (await res.json()) as { text?: unknown };
      return typeof data.text === "string" ? data.text : "";
    }

    async function speakTurn(id: string, text: string): Promise<Blob | null> {
      // A typed turn still streaming: let it finish, then send the words.
      for (let waited = 0; waited < 30_000; waited += 250) {
        if (!busy) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      // A user switch since these words were recorded ends the call (via
      // liveSession): they are not sent.
      liveSession();
      if (id !== callId) return null;
      const answer = await send(text.slice(0, MAX_CHARS));
      // Hung up while the reply streamed: nothing more to speak or bill.
      if (id !== callId) return null;
      const current = liveSession();
      if (!answer?.id || !current) return null;
      const res = await fetch(
        `${api}/conversations/${encodeURIComponent(current.conversationId)}/messages/${encodeURIComponent(answer.id)}/speech?lang=${lang}&callId=${id}`,
        {
          method: "POST",
          credentials: "omit",
          headers: { "X-Visitor-Token": current.token, ...identity.headers() },
        },
      );
      if (res.status === 204) return null;
      if (!res.ok) throw await turnFailure(res);
      return res.blob();
    }

    async function askForHuman() {
      const current = liveSession();
      if (!current || humanBusy) return;
      humanBusy = true;
      showError(null);
      updateBanner();
      // Bound to this site user: a reset meanwhile drops the answer and retry.
      const gen = visitorGen;
      try {
        const res = await fetch(
          `${api}/conversations/${encodeURIComponent(current.conversationId)}/escalate`,
          {
            method: "POST",
            credentials: "omit",
            headers: {
              "content-type": "application/json",
              "Accept-Language": lang,
              "X-Visitor-Token": current.token,
              ...identity.headers(),
            },
            body: JSON.stringify({ reason: "user_request" }),
            signal: AbortSignal.timeout(HISTORY_READ_TIMEOUT_MS),
          },
        );
        if (gen !== visitorGen) return;
        if (!res.ok) throw new Error(String(res.status));
        statusClock.wrote();
        handling = "waiting";
        watching = true;
        humanBusy = false;
        updateBanner();
        input.focus();
        // The stored notice and the real status come with the next read.
        await sync();
        schedulePoll(true);
      } catch {
        if (gen !== visitorGen) return;
        humanBusy = false;
        updateBanner();
        showError(
          "generic",
          retryAs(gen, () => void askForHuman()),
        );
      }
    }

    // ── Rating a resolved conversation ──
    async function sendCsat(choice: Csat) {
      const current = liveSession();
      if (!current || choice === csat || csatBusy) return;
      // Further clicks wait for this answer (buttons stay enabled so focus
      // is not lost); the shown choice is always the stored one.
      csatBusy = true;
      showError(null);
      // Bound to this site user: a reset meanwhile drops the answer and retry.
      const gen = visitorGen;
      const retry = retryAs(gen, () => void sendCsat(choice));
      try {
        const res = await fetch(
          `${api}/conversations/${encodeURIComponent(current.conversationId)}/csat`,
          {
            method: "POST",
            credentials: "omit",
            headers: {
              "Content-Type": "application/json",
              "X-Visitor-Token": current.token,
              ...identity.headers(),
            },
            body: JSON.stringify({ rating: choice }),
          },
        );
        if (gen !== visitorGen) return;
        if (res.status === 401 || res.status === 404) {
          if (session?.token === current.token) expire();
          return;
        }
        if (res.status === 409) {
          // Reopened meanwhile: the next read hides the prompt.
          void sync(true);
          return;
        }
        if (!res.ok) {
          showError(res.status === 429 ? "rate" : "generic", retry);
          return;
        }
        csat = choice;
        csatClock.wrote();
        updateBanner();
        live.textContent = "";
        setTimeout(() => {
          live.textContent = t.csatThanks;
        }, 50);
      } catch {
        if (gen === visitorGen) showError("network", retry);
      } finally {
        // A stale request must not unlock a newer user's rating.
        if (gen === visitorGen) csatBusy = false;
      }
    }

    // ── Sending ──
    function post(
      text: string,
      retryOfMessageId: string | undefined,
      signal: AbortSignal,
    ) {
      // First: it re-reads the site's identity (and drops a changed user's session).
      const current = liveSession();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Accept-Language": lang,
        ...identity.headers(),
      };
      if (current) headers["X-Visitor-Token"] = current.token;
      return fetch(`${api}/chat/stream`, {
        method: "POST",
        credentials: "omit",
        signal,
        headers,
        body: JSON.stringify({
          conversationId: current?.conversationId,
          // getRandomValues, not randomUUID: customer sites may be plain http.
          visitorId: getVisitorId(store, agentId, () =>
            Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
              b.toString(16).padStart(2, "0"),
            ).join(""),
          ),
          channel: "widget",
          // A turn already stored (its stream broke): answered by id, not stored again.
          retryOfMessageId,
          // Pre-chat answers until the server confirms them (a failed save
          // is retried on the next turn).
          visitor: preStored ? undefined : (pre ?? undefined),
          // The server keeps the history: send only the new turn.
          messages: [{ role: "user", content: text }],
        }),
      });
    }

    async function send(
      text: string,
      pending?: Msg,
      isRestart = false,
    ): Promise<Msg | undefined> {
      if (busy || !text || text.length > MAX_CHARS) return;
      if (needsPre()) {
        // No conversation yet and no answers: the form first, then this text.
        held = { text, msg: pending };
        updateView();
        preInputs[preFields[0]?.key ?? "name"]?.focus();
        return;
      }
      // The turn belongs to the site's user as of now (needsPre re-read the
      // identity). A switch noticed later, even while the restored history
      // loads below, drops the rest of it.
      const gen = visitorGen;
      const isStale = () => gen !== visitorGen;
      if (liveSession() && !historyLoaded) {
        // Load the stored history first so it cannot interleave with this turn.
        busy = true;
        await sync(true);
        if (isStale()) return;
        busy = false;
      }
      expired = false;
      updateBanner();
      showError(null);
      const userMsg = pending ?? { role: "user", text };
      // The stored copy already on screen stands for a retried stored turn.
      const retry = storedRetry(messages, userMsg.storedId, !!liveSession());
      const retryOf = retry.id;
      const shown = retry.copy ?? userMsg;
      if (shown === userMsg && !userMsg.el?.isConnected) {
        userMsg.el = undefined;
        add(userMsg);
      }
      shown.el?.classList.remove("failed");
      const fail = (kind: ErrorKind, canRetry = true, message?: string) => {
        if (isStale()) return;
        shown.el?.classList.add("failed");
        showError(
          kind,
          canRetry ? retryAs(gen, () => void send(text, userMsg)) : undefined,
          message,
        );
      };
      setBusy(true);
      // A reset aborts this turn's request so the next user is not kept waiting.
      const turnAbort = new AbortController();
      sendAbort = turnAbort;
      let reply = null as Msg | null;
      try {
        let res: Response;
        // Whether this request carried a session, even if a poll drops it meanwhile.
        const hadSession = !!liveSession();
        try {
          res = await post(text, retryOf, turnAbort.signal);
        } catch {
          fail("network");
          return;
        }
        // Reset or switched while this request was out: its answer (and the
        // session it would save) belong to the previous user.
        if (isStale()) return;
        if (
          (res.status === 401 ||
            res.status === 404 ||
            (await isIdentityMismatch(res))) &&
          hadSession &&
          !isRestart
        ) {
          // The stored conversation is gone, its token was rejected, or it
          // belongs to another signed-in user (#514): start fresh once.
          if (isStale()) return;
          expire();
          setBusy(false);
          // A new conversation stores the turn afresh.
          userMsg.storedId = undefined;
          return await send(text, userMsg, true);
        }
        if (res.status === 422) {
          const refused = preErrorOf(await res.json().catch(() => null));
          if (refused) {
            // Back to the form as the owner has it now (the 422 carries it),
            // problems marked; the text waits there.
            preFields = refused.fields;
            preForm?.remove();
            preForm = null;
            pre = null;
            held = { text, msg: userMsg };
            userMsg.el?.remove();
            messages = messages.filter((m) => m !== userMsg);
            updateView();
            showPreErrors(refused.errors);
            return;
          }
        }
        if (
          res.status === 403 &&
          isCountryBlocked(await res.json().catch(() => null))
        ) {
          fail("region", false);
          return;
        }
        if (!res.ok || !res.body) {
          fail(
            res.status === 429
              ? "rate"
              : res.status === 403 || res.status === 404 || res.status === 503
                ? "unavailable"
                : "generic",
            res.status !== 403,
          );
          return;
        }
        saveSession(res);
        if (res.headers.get("X-Pre-Chat-Stored") === "true") preStored = true;
        // Names this turn's stored message, so recovery never matches by text.
        userMsg.storedId = res.headers.get("X-Visitor-Message-Id") ?? undefined;
        updateBanner();

        let broken = false;
        // The server reported a failed turn (provider error, turn deadline),
        // in its own words: not a dropped connection.
        let failed: string | null = null;
        let complete = false;
        let frame = 0;
        const parse = createSseParser((event) => {
          // A user switch mid-stream: the rest of A's answer is not shown.
          if (isStale()) return;
          if (event.type === "text-delta" && typeof event.delta === "string") {
            reply ??= add({ role: "assistant", text: "" });
            reply.text += event.delta;
            typing.hidden = true;
            frame ||= requestAnimationFrame(() => {
              frame = 0;
              if (reply && !isStale()) render(reply);
            });
          } else if (event.type === "error") {
            broken = true;
            const said =
              typeof event.errorText === "string" ? event.errorText.trim() : "";
            failed = said ? said.slice(0, 300) : t.generic;
          } else if (event.type === "done") {
            complete = true;
          }
        });
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const step = await reader.read();
            if (step.done) break;
            parse(decoder.decode(step.value, { stream: true }));
          }
          parse(decoder.decode(), true);
        } catch {
          broken = true;
        }
        if (isStale()) return;
        // A body that ends without [DONE] was cut off mid-answer.
        if (!complete) broken = true;
        cancelAnimationFrame(frame);
        if (reply && !isStale()) render(reply);
        // Still busy while reconciling, so a second send cannot interleave.
        typing.hidden = true;
        // A failure the server reported is shown now, not after the history
        // read (bounded by HISTORY_READ_TIMEOUT_MS).
        if (failed) fail("generic", true, failed);
        const added = (await sync(true)) ?? [];
        // The site's user changed during this turn: nothing of it is shown.
        if (isStale()) return;
        // This turn's stored answer, whichever read (this one or a poll) fetched it.
        const answer = findAnswer(messages, userMsg.storedId);
        const done = reply && !broken ? reply : answer;
        const others = added.filter((m) => m.role === "human" && m !== done);
        if (!done) {
          // No stored answer to this turn: offer to send it again.
          if (failed) fail("generic", true, failed);
          else fail("network");
        } else if (failed) {
          showError(null);
        }
        announce(done ? [done, ...others] : others);
        schedulePoll(true);
        return answer;
      } finally {
        // A stale turn leaves busy alone: the reset freed it, and a newer
        // turn may hold it now.
        if (!isStale() && busy) setBusy(false);
        if (sendAbort === turnAbort) sendAbort = null;
      }
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
}

boot();
