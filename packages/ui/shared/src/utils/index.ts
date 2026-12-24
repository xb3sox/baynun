import { createCn } from "cn/config";

/** The type roles of styles/globals.css (BRAND §4.2) set a font size too. */
const TYPE_ROLES = [
  "h1",
  "h2",
  "band",
  "closing",
  "quote",
  "record",
  "lead",
  "body",
  "title",
  "message",
];

/** Merges class names; of two text sizes, a type role included, the last wins. */
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ type: TYPE_ROLES }] } },
});
