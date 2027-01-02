/**
 * Arabic for `next/og`. It measures letters as if they were not joined, and
 * puts words in the wrong order around a full stop or a bracket. So it gets a
 * finished line: every letter in its joined shape, from left to right as the
 * eye meets them.
 */

/** A letter's shapes, as Unicode lists them: alone, end, start, middle. */
const SHAPES = new Map<string, string[]>();

// Arabic letters and lam with alef, then the rarer letters (گ, چ, ڤ).
for (const [first, last] of [
  [0xfe80, 0xfefc],
  [0xfb50, 0xfbff],
] as const) {
  for (let code = first; code <= last; code += 1) {
    const shape = String.fromCharCode(code);
    const letter = shape.normalize("NFKC");
    if (letter.length > 1 && !letter.startsWith("ل")) continue;
    const shapes = SHAPES.get(letter);
    if (shapes) shapes.push(shape);
    // The font has no code of its own for a rarer letter that stands alone.
    else SHAPES.set(letter, [first === 0xfe80 ? shape : letter]);
  }
}

const shapesOf = (letter = "") => SHAPES.get(letter) ?? [letter];

/** Vowel marks (the logo has none either), stretches and hidden signs. */
const DROPPED = /[\p{Mn}\p{Cf}\u0640]/gu;

const joinLetters = (text: string) => {
  const letters =
    text
      .normalize("NFC")
      .replace(DROPPED, "")
      .match(/ل[آأإا]|./gsu) ?? [];

  return letters
    .map((letter, index) => {
      const shapes = shapesOf(letter);
      // Two shapes: it joins the letter before it. Four: the next one too.
      const before =
        shapes.length > 1 && shapesOf(letters[index - 1]).length > 2;
      const after =
        shapes.length > 2 && shapesOf(letters[index + 1]).length > 1;
      return shapes[(before ? 1 : 0) + (after ? 2 : 0)] ?? letter;
    })
    .join("");
};

/** Arabic letters, joined or alone. Not the digits. */
const ARABIC = "\\u0620-\\u064A\\u0671-\\u06D3\\uFB50-\\uFEFC";
const OTHER = `(?![${ARABIC}])[\\p{L}\\p{N}]`;
/** Latin words and numbers keep their own order ("Baynun 24", "24/7"). */
const PARTS = new RegExp(`${OTHER}(?:[^${ARABIC}]*${OTHER})?|.`, "gsu");

const MIRRORED: Record<string, string> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "«": "»",
  "»": "«",
};

export const arabicLine = (text: string) =>
  (joinLetters(text).match(PARTS) ?? [])
    .map((part) => MIRRORED[part] ?? part)
    .reverse()
    .join("");
