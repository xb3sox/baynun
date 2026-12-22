import { expect, test } from "@playwright/test";

import { findKeyboardIssues } from "../helpers/a11y";

/**
 * Checks the keyboard walk itself (#963): browsers end a page and scroll to
 * focus differently, so each one must pass a good page and still report a
 * broken one.
 */
const buttons = [1, 2, 3, 4, 5].map((n) => `<button>b${n}</button>`);
const ring = "<style>:focus{outline:3px solid red}</style>";
const onTab = (body: string, at = 3) =>
  `<script>document.querySelectorAll("button")[${at}].addEventListener("keydown",(e)=>{if(e.key==="Tab"){e.preventDefault();${body}}})</script>`;

const CASES = [
  { name: "a good page", html: "", issue: null },
  {
    name: "a tall page",
    html: "<style>button{display:block;margin-bottom:1500px}</style>",
    issue: null,
  },
  {
    name: "a trap",
    html: onTab(""),
    issue: 'stuck on button "b4"',
  },
  {
    name: "a loop",
    html: onTab('document.querySelectorAll("button")[1].focus()'),
    issue: 'trap: focus looped back to button "b2"',
  },
  {
    name: "a missing focus ring",
    html: "<style>button:nth-of-type(3):focus{outline:none}</style>",
    issue: 'no focus indicator: button "b3"',
  },
  {
    name: "a stop off screen",
    html: "<style>button:nth-of-type(3){position:fixed;left:-5000px}</style>",
    issue: 'off screen: button "b3"',
  },
];

// Firefox keeps focus on the last control at the page's end anyway, so a trap
// there looks the same.
test("keyboard walk: a trap on the last control", async ({
  page,
  browserName,
}) => {
  await page.setContent(ring + buttons.join("") + onTab("", 4));
  expect(await findKeyboardIssues(page)).toEqual(
    browserName === "firefox" ? [] : ['stuck on button "b5"'],
  );
});

for (const { name, html, issue } of CASES) {
  test(`keyboard walk: ${name}`, async ({ page }) => {
    await page.setContent(ring + buttons.join("") + html);
    expect(await findKeyboardIssues(page)).toEqual(issue ? [issue] : []);
  });
}
