/**
 * An AI reply's list or product cards (issue #510), under the newest
 * message in place of its quick replies. A tap sends the choice's label as
 * the visitor's message; a card's link opens its page in a new tab. Every
 * text picks its own direction, so Arabic and English sit side by side.
 */
export interface Choice {
  id: string;
  label: string;
  description?: string;
  price?: string;
  imageUrl?: string;
  url?: string;
}

export interface Choices {
  type: "list" | "cards";
  items: Choice[];
}

const isHttps = (value: unknown): value is string =>
  typeof value === "string" && /^https:\/\//i.test(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/** The server's `interactive` field, malformed entries dropped. */
export function choicesOf(value: unknown): Choices | null {
  if (!value || typeof value !== "object") return null;
  const { type, items } = value as { type?: unknown; items?: unknown };
  if ((type !== "list" && type !== "cards") || !Array.isArray(items)) {
    return null;
  }
  const kept = items.flatMap((item: unknown): Choice[] => {
    if (!item || typeof item !== "object") return [];
    const fields = item as Record<string, unknown>;
    const label = text(fields.label);
    if (typeof fields.id !== "string" || !label) return [];
    const description = text(fields.description);
    const price = text(fields.price);
    return [
      {
        id: fields.id,
        label,
        ...(description ? { description } : {}),
        ...(price ? { price } : {}),
        ...(isHttps(fields.imageUrl) ? { imageUrl: fields.imageUrl } : {}),
        ...(isHttps(fields.url) ? { url: fields.url } : {}),
      },
    ];
  });
  return kept.length > 0 ? { type, items: kept } : null;
}

/** Choices shown now: only the last message's, only an AI reply's. */
export function currentChoices(
  messages: ReadonlyArray<{ role: string; choices?: Choices | null }>,
  busy: boolean,
): Choices | null {
  const last = messages[messages.length - 1];
  if (busy || last?.role !== "assistant") return null;
  return last.choices ?? null;
}

/** Fills `box` with the list rows or cards; hidden when there are none. */
export function fillChoices(
  doc: Document,
  box: HTMLElement,
  choices: Choices | null,
  onPick: (label: string) => void,
  labels: { group: string; view: string },
): void {
  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    cls: string,
    content?: string,
  ) => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (content !== undefined) {
      node.textContent = content;
      node.dir = "auto";
    }
    return node;
  };
  box.replaceChildren();
  box.hidden = !choices;
  if (!choices) return;
  box.className = `picks ${choices.type}`;
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", labels.group);
  for (const item of choices.items) {
    const pick = el("button", choices.type === "list" ? "row" : "pick");
    pick.type = "button";
    pick.dir = "auto";
    pick.append(el("span", "t", item.label));
    if (item.price) pick.append(el("span", "p", item.price));
    if (item.description) pick.append(el("span", "d", item.description));
    pick.addEventListener("click", () => onPick(item.label));
    if (choices.type === "list") {
      box.append(pick);
      continue;
    }
    const card = el("div", "card");
    if (item.imageUrl) {
      // Decorative: the title right under it names the product.
      const img = el("img", "");
      img.src = item.imageUrl;
      img.alt = "";
      img.loading = "lazy";
      img.setAttribute("referrerpolicy", "no-referrer");
      card.append(img);
    }
    card.append(pick);
    if (item.url) {
      const link = el("a", "view", labels.view);
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", `${labels.view}: ${item.label}`);
      card.append(link);
    }
    box.append(card);
  }
}
