/** A DOM element with a class, attributes and text (the widget never uses innerHTML). */
export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  attrs?: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const [k, v] of Object.entries(attrs ?? {})) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
};
