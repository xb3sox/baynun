/**
 * Turns an agent reply written for a chat window into text a voice reads
 * well (issue #526): no citation marks, links, markdown or machine lines.
 */
const MACHINE_LINE = /^\s*\[\[[A-Z_]+\]\].*$/gm;
const CITATION = /\s*\[\d+(?:\s*,\s*\d+)*\]/g;
const MARKDOWN_LINK = /\[([^\]]+)\]\([^)]+\)/g;
const URL = /\bhttps?:\/\/\S+/gi;
const MARKUP = /[*_`#>|~]+/g;
const LIST_MARKER = /^\s*(?:[-•]|\d+[.)])\s+/gm;

export function toSpeakableText(text: string): string {
  return text
    .replace(MACHINE_LINE, "")
    .replace(MARKDOWN_LINK, "$1")
    .replace(URL, "")
    .replace(CITATION, "")
    .replace(LIST_MARKER, "")
    .replace(MARKUP, "")
    .replace(/\s+/g, " ")
    .trim();
}
