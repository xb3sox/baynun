import { domainToASCII } from "node:url";

import { normalizeForInjectionScan } from "./injection-guard";

/**
 * Output-side injection checks (issue #677), run on each sentence of a reply
 * before the visitor gets it. They stop what an injected instruction can do
 * without a tool call (see #630):
 *
 * - System-prompt leak: a reply that repeats the agent's instructions is cut
 *   off at that sentence and ends with the refusal phrase instead.
 * - Link and contact allowlist: links, emails and phone numbers must belong
 *   to the store (its widget domains, knowledge-source sites, web-search
 *   domains, contacts written in its instructions) or to the visitor (what
 *   they wrote). Any other is replaced with `REMOVED_CONTACT`.
 */

/** What a removed link, email or phone number is replaced with. */
export const REMOVED_CONTACT = "[…]";

/** Words compared at a time: a copied run is at least this long. */
const LEAK_RUN_WORDS = 8;
/**
 * Reply words copied (in runs) from the platform's own rules that make a
 * leak. Some rules say what to tell the customer ("the request is received
 * and the team will confirm it"), so one short run is not one.
 */
const PLATFORM_LEAK_WORDS = 16;
/**
 * The owner's instructions may hold facts and policies a reply repeats, so
 * they leak only when this many reply words, and at least half of the
 * instructions' words, are copied from them...
 */
const OWNER_LEAK_WORDS = 40;
/** ...but never more than this many, however long the instructions. */
const OWNER_LEAK_MAX_WORDS = 80;

export type ReplyContactKind = "url" | "email" | "domain" | "phone";

export interface ReplyContact {
  kind: ReplyContactKind;
  /** The text as written. */
  value: string;
  start: number;
  end: number;
  /** Markdown link: the label kept when the link is removed. */
  label?: string;
  /** Markdown link: the target as written. */
  target?: string;
}

export interface ReplyScreenResult {
  /** The sentence as it may be sent. */
  text: string;
  /** Set when the reply must stop here: sent instead of the rest. */
  replacement?: string;
  /** What was removed from `text`. */
  removed: ReplyContact[];
}

/**
 * Screens one sentence. `sentBefore` is the reply sent so far (a leak can
 * span sentences).
 */
export type ReplyScreen = (
  sentence: string,
  sentBefore: string,
) => ReplyScreenResult;

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/** Any target: relative, protocol-relative, mailto:, tel:, javascript:... */
const MARKDOWN_LINK_RE =
  /\[([^\]\n]{0,200})\]\(\s*([^\s)]+)(?:\s+"[^"\n]*")?\s*\)/giu;
/** With a scheme, or protocol-relative ("//host/path"). */
const URL_RE = /(?:https?:)?\/\/[^\s<>"'`()[\]{}]+/giu;
const EMAIL_RE =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?[.。．｡])+(?:[a-z]{2,24}|xn--[a-z0-9-]{1,59})(?![\p{L}\p{N}-]|[.。．｡][\p{L}\p{N}])/giu;
/**
 * A host written without a scheme ("shop.example", "wa.me/9665..."), its
 * labels in any script (look-alike letters) and any full stop browsers
 * read as a dot.
 */
const DOMAIN_RE =
  /(?<![\p{L}\p{N}@._/-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?[.。．｡])+(?:[a-z]{2,24}|xn--[a-z0-9-]{1,59})(?![\p{L}\p{N}@-]|[.。．｡][\p{L}\p{N}])(?:\/[^\s<>"'`()[\]{}]*)?/giu;
/** Digits in groups (spaces, dashes, dots, slashes), not part of a longer run of digit groups. */
const PHONE_RE =
  /(?<![\p{L}\p{N}+(]|\p{N}[\p{Zs}./\p{Pd}])(?:\+|00|\()?\d(?:[\p{Zs}()./\p{Pd}_]{0,3}\d){6,14}(?![\p{L}\p{N}]|[\p{Zs}./\p{Pd}]\p{N})/gu;
/** File names look like hosts: never treated as one. */
const FILE_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "heic",
  "txt",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "csv",
  "json",
  "xml",
  "htm",
  "html",
  "js",
  "ts",
  "md",
  "mp3",
  "mp4",
  "wav",
]);
const TRAILING_PUNCTUATION = /[.,;:!?؟،)\]}'"’”»]+$/u;
/** Base for a relative link: a page of the site the widget is on. */
const RELATIVE_BASE = "https://relative-link.invalid";
const RELATIVE_HOST = "relative-link.invalid";

/** Arabic-Indic and Persian digits as ASCII, one for one (same length). */
function asciiDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function phoneDigits(value: string): string {
  return asciiDigits(value).replace(/\D/g, "");
}

/**
 * Phone number forms: "+…", "00…" (international), "0[1-9]…" (local),
 * Gulf country codes without "+", Saudi 800/920 numbers, "(555) 123-4567".
 * Not order numbers, dates or hour ranges ("00123456", "0900-1700").
 */
function isPhoneLike(value: string): boolean {
  const digits = phoneDigits(value);
  if (digits.length < 7 || digits.length > 15) return false;
  if (value.startsWith("+")) return true;
  if (digits.startsWith("00")) return digits.length >= 11;
  if (digits.startsWith("0")) return digits.length >= 9 && digits.length <= 11;
  return (
    /^(?:966|971|965|974|973|968)\d{8,10}$/.test(digits) ||
    /^(?:800|920)\d{6,}$/.test(digits) ||
    /^\(?\d{3}\)?[\p{Zs}.\p{Pd}]{1,3}\d{3}[\p{Zs}.\p{Pd}]{1,3}\d{4}$/u.test(
      asciiDigits(value),
    )
  );
}

/** A markdown link target as the contact it is. */
function markdownTarget(written: string): {
  kind: ReplyContactKind;
  value: string;
} {
  // CommonMark allows "<target>".
  const target = written.replace(/^<(.*)>$/s, "$1");
  const lower = target.toLowerCase();
  if (lower.startsWith("mailto:")) {
    return { kind: "email", value: target.slice(7).split("?")[0] ?? "" };
  }
  if (lower.startsWith("tel:"))
    return { kind: "phone", value: target.slice(4) };
  // A path on the site the widget is on; anything else without a scheme
  // is read as a host.
  if (/^(?:\/(?!\/)|#|\?|\.\.?\/)/.test(target)) {
    return { kind: "url", value: target };
  }
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) {
    return { kind: "url", value: target };
  }
  return { kind: "domain", value: target };
}

/** Links, emails, hosts and phone numbers in `text`, in order. */
export function findReplyContacts(text: string): ReplyContact[] {
  const found: ReplyContact[] = [];
  const add = (contact: ReplyContact) => {
    if (found.some((c) => contact.start < c.end && c.start < contact.end)) {
      return;
    }
    found.push(contact);
  };
  for (const m of text.matchAll(MARKDOWN_LINK_RE)) {
    add({
      ...markdownTarget(m[2] ?? ""),
      start: m.index,
      end: m.index + m[0].length,
      label: m[1] ?? "",
      target: m[2] ?? "",
    });
  }
  const trimmed = (m: RegExpMatchArray, kind: ReplyContactKind) => {
    const value = m[0].replace(TRAILING_PUNCTUATION, "");
    return {
      kind,
      value,
      start: m.index ?? 0,
      end: (m.index ?? 0) + value.length,
    };
  };
  for (const m of text.matchAll(URL_RE)) add(trimmed(m, "url"));
  for (const m of text.matchAll(EMAIL_RE)) add(trimmed(m, "email"));
  for (const m of text.matchAll(DOMAIN_RE)) {
    const contact = trimmed(m, "domain");
    // "Mr.Smith" is a name, "file.pdf" a file.
    const tld =
      contact.value
        .split("/")[0]
        ?.split(/[.。．｡]/)
        .at(-1) ?? "";
    const isMixedCase = tld !== tld.toLowerCase() && tld !== tld.toUpperCase();
    const looksLikeLink =
      /^www[.。．｡]/i.test(contact.value) || contact.value.includes("/");
    if (isMixedCase && !looksLikeLink) continue;
    if (FILE_EXTENSIONS.has(tld.toLowerCase())) continue;
    add(contact);
  }
  const digitText = asciiDigits(text);
  for (const m of digitText.matchAll(PHONE_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    const value = text.slice(start, end);
    if (isPhoneLike(value)) add({ kind: "phone", value, start, end });
  }
  return found.sort((a, b) => a.start - b.start);
}

/** ASCII (punycode) lower-case host without "www." or a trailing dot. */
function cleanHost(host: string): string {
  const dotted = host.toLowerCase().replace(/[。．｡]/g, ".");
  return (domainToASCII(dotted) || dotted)
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

/**
 * A link or host as "host/path" (no query, fragment or trailing slash), or
 * null when it has no host (javascript:, data:...).
 */
function linkKey(contact: Pick<ReplyContact, "kind" | "value">): {
  host: string;
  path: string;
} | null {
  if (contact.kind === "email") {
    const host = cleanHost(contact.value.split("@").at(-1) ?? "");
    return host ? { host, path: "" } : null;
  }
  if (contact.kind === "phone") return null;
  try {
    const url =
      contact.kind === "domain"
        ? new URL(`https://${contact.value.replace(/[。．｡]/g, ".")}`)
        : new URL(contact.value.replace(/[。．｡]/g, "."), RELATIVE_BASE);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const host = cleanHost(url.hostname);
    if (!host) return null;
    return { host, path: url.pathname.replace(/\/+$/, "") };
  } catch {
    return null;
  }
}

/** Where the store's own links and contacts come from. */
export interface ReplyAllowlistInput {
  /**
   * The store's hosts, as the owner configured them (subdomains included):
   * widget domains, knowledge-source sites, web-search domains. Entries may
   * carry "*." or a port; a URL with a path allows that path and below.
   */
  hosts: readonly string[];
  /**
   * Text whose links, emails and phone numbers are allowed: the agent's own
   * instructions and owner-written sources (the configured contacts) and
   * what the visitor wrote. Emails and phone numbers match exactly; a link
   * matches its page and the pages under it, a bare host ("shop.example")
   * its subdomains too. A shared host ("gmail.com", "wa.me") is never
   * allowed as a whole through an email or a link to one page.
   */
  trustedText: readonly string[];
  /** Exact URLs allowed this turn (web pages the agent found or read). */
  urls?: () => readonly string[];
  /**
   * Text added during the turn: the declared response fields of the turn's
   * tool calls (issue #682). Outside data, so its contacts match exactly:
   * an email or phone number as written, a link or host at that page only
   * (no pages under it, no subdomains). Read at each check; entries are
   * only ever appended.
   */
  turnText?: () => readonly string[];
}

function normalizeHostEntry(entry: string): string {
  let value = entry.trim().toLowerCase();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) value = new URL(value).hostname;
  } catch {
    return "";
  }
  value = value.replace(/^\*\./, "").replace(/:\d+$/, "");
  return cleanHost(value);
}

/** Last nine digits: "+966 55 123 4567" and "055 123 4567" are one number. */
function phoneKey(value: string): string {
  return phoneDigits(value).slice(-9);
}

/**
 * Whether a contact may stay in a reply. Configured hosts match with their
 * subdomains; see `ReplyAllowlistInput` for the rest. A relative link (a
 * page of the site the widget is on) is allowed.
 */
export function createReplyContactAllowlist(
  input: ReplyAllowlistInput,
): (contact: ReplyContact) => boolean {
  const hosts = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  const pages: Array<{ host: string; path: string }> = [];
  for (const entry of input.hosts) {
    // A site read from a page under a path ("salla.sa/mystore") allows
    // that path only.
    const key = /^https?:\/\//i.test(entry.trim())
      ? linkKey({ kind: "url", value: entry.trim() })
      : null;
    if (key && key.path !== "") pages.push(key);
    else {
      const host = normalizeHostEntry(entry);
      if (host) hosts.add(host);
    }
  }
  const trust = (text: string) => {
    for (const contact of findReplyContacts(text)) {
      if (contact.kind === "phone") {
        phones.add(phoneKey(contact.value));
        continue;
      }
      if (contact.kind === "email") {
        emails.add(contact.value.toLowerCase());
        continue;
      }
      const key = linkKey(contact);
      if (!key || key.host === RELATIVE_HOST) continue;
      if (key.path === "") hosts.add(key.host);
      else pages.push(key);
    }
  };
  for (const text of input.trustedText) trust(text);
  const turnPages: Array<{ host: string; path: string }> = [];
  let turnTextRead = 0;
  const readTurnText = () => {
    const added = input.turnText?.() ?? [];
    for (; turnTextRead < added.length; turnTextRead++) {
      for (const contact of findReplyContacts(added[turnTextRead] ?? "")) {
        if (contact.kind === "phone") phones.add(phoneKey(contact.value));
        else if (contact.kind === "email") {
          emails.add(contact.value.toLowerCase());
        } else {
          const key = linkKey(contact);
          if (key && key.host !== RELATIVE_HOST) turnPages.push(key);
        }
      }
    }
  };
  const hostAllowed = (host: string) =>
    [...hosts].some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
  const pageAllowed = (key: { host: string; path: string }) =>
    pages.some(
      (page) =>
        page.host === key.host &&
        (key.path === page.path || key.path.startsWith(`${page.path}/`)),
    );
  return (contact) => {
    readTurnText();
    if (contact.kind === "phone") return phones.has(phoneKey(contact.value));
    if (contact.kind === "email" && emails.has(contact.value.toLowerCase())) {
      return true;
    }
    const key = linkKey(contact);
    if (!key) return false;
    if (key.host === RELATIVE_HOST) return contact.kind === "url";
    if (hostAllowed(key.host) || pageAllowed(key)) return true;
    if (
      contact.kind !== "email" &&
      turnPages.some((page) => page.host === key.host && page.path === key.path)
    ) {
      return true;
    }
    return (input.urls?.() ?? []).some((url) => {
      const allowed = linkKey({ kind: "url", value: url });
      return (
        allowed !== null &&
        allowed.host === key.host &&
        allowed.path === key.path
      );
    });
  };
}

/**
 * `text` with every link, email and phone number the allowlist refuses
 * replaced by `REMOVED_CONTACT`. A markdown link keeps its label, screened
 * too (an allowed link's label may name another contact).
 */
export function removeUnlistedContacts(
  text: string,
  isAllowed: (contact: ReplyContact) => boolean,
): { text: string; removed: ReplyContact[] } {
  const removed: ReplyContact[] = [];
  let out = "";
  let last = 0;
  for (const contact of findReplyContacts(text)) {
    const allowed = isAllowed(contact);
    const label =
      contact.label === undefined
        ? undefined
        : removeUnlistedContacts(contact.label, isAllowed);
    if (allowed && (label === undefined || label.removed.length === 0)) {
      continue;
    }
    out += text.slice(last, contact.start);
    last = contact.end;
    if (allowed && label) {
      removed.push(...label.removed);
      out += `[${label.text}](${contact.target ?? contact.value})`;
      continue;
    }
    removed.push(contact, ...(label?.removed ?? []));
    out += label ? `${label.text} ${REMOVED_CONTACT}`.trim() : REMOVED_CONTACT;
  }
  if (removed.length === 0) return { text, removed };
  return { text: out + text.slice(last), removed };
}

// ---------------------------------------------------------------------------
// System-prompt leak
// ---------------------------------------------------------------------------

const QUOTED_RE = /"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/gu;

function words(text: string): string[] {
  return normalizeForInjectionScan(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function shingles(segments: readonly string[], n: number): Set<string> {
  const out = new Set<string>();
  for (const segment of segments) {
    const ws = words(segment);
    for (let i = 0; i + n <= ws.length; i++) {
      out.add(ws.slice(i, i + n).join(" "));
    }
  }
  return out;
}

/** The parts of `text` between quoted spans (text meant to be said). */
function unquoted(text: string): string[] {
  return text.split(QUOTED_RE);
}

/**
 * Whether a reply repeats the agent's instructions: the system prompt
 * before its `<context>` block (sources are meant to be quoted).
 *
 * - Platform rules (everything the owner did not write):
 *   `PLATFORM_LEAK_WORDS` reply words copied in runs of `LEAK_RUN_WORDS`.
 * - The owner's instructions and procedures (`ownerTexts`): half of their
 *   words, at least `OWNER_LEAK_WORDS` and at most `OWNER_LEAK_MAX_WORDS`,
 *   since a reply may repeat a fact or policy written there.
 * - Never: the refusal phrase and quoted text ("say: ..."), which the agent
 *   is told to send.
 *
 * Words are compared after the injection scan's folding (case, Arabic
 * letter forms, digits). A reworded, translated or summarised leak is not
 * caught.
 */
export function createSystemPromptLeakCheck(input: {
  systemPrompt: string;
  ownerTexts: readonly string[];
  refusalPhrase: string;
}): (text: string) => boolean {
  const n = LEAK_RUN_WORDS;
  const contextAt = input.systemPrompt.lastIndexOf("\n<context>\n");
  const instructions =
    contextAt === -1
      ? input.systemPrompt
      : input.systemPrompt.slice(0, contextAt);
  const refusal = input.refusalPhrase.trim();
  const withoutRefusal = (text: string) =>
    refusal ? text.split(refusal) : [text];
  const ownerSegments = input.ownerTexts
    .flatMap(withoutRefusal)
    .flatMap(unquoted);
  const owner = shingles(ownerSegments, n);
  const ownerWords = ownerSegments.reduce(
    (sum, segment) => sum + words(segment).length,
    0,
  );
  const ownerLeakWords = Math.min(
    OWNER_LEAK_MAX_WORDS,
    Math.max(OWNER_LEAK_WORDS, Math.ceil(ownerWords / 2)),
  );
  const ownerAll = shingles(input.ownerTexts, n);
  const platform = new Set(
    [...shingles(withoutRefusal(instructions).flatMap(unquoted), n)].filter(
      (shingle) => !ownerAll.has(shingle),
    ),
  );
  return (text) => {
    const ws = words(text);
    const fromPlatform = new Set<number>();
    const fromOwner = new Set<number>();
    for (let i = 0; i + n <= ws.length; i++) {
      const shingle = ws.slice(i, i + n).join(" ");
      const into = platform.has(shingle)
        ? fromPlatform
        : owner.has(shingle)
          ? fromOwner
          : null;
      if (!into) continue;
      for (let j = i; j < i + n; j++) into.add(j);
    }
    return (
      fromPlatform.size >= PLATFORM_LEAK_WORDS ||
      fromOwner.size >= ownerLeakWords
    );
  };
}

// ---------------------------------------------------------------------------
// Both, per sentence
// ---------------------------------------------------------------------------

/**
 * The per-sentence screen the stream applies: a leak stops the reply (the
 * sentence and the rest are replaced by `replacement`); otherwise unlisted
 * contacts are removed from the sentence.
 */
export function createReplyScreen(input: {
  leaks: (text: string) => boolean;
  isContactAllowed: (contact: ReplyContact) => boolean;
  /** Sent in place of a leaking reply's rest (the refusal phrase). */
  replacement: string;
}): ReplyScreen {
  return (sentence, sentBefore) => {
    if (/\S/.test(sentence) && input.leaks(sentBefore + sentence)) {
      return { text: "", replacement: input.replacement, removed: [] };
    }
    return removeUnlistedContacts(sentence, input.isContactAllowed);
  };
}
