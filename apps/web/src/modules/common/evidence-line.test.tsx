import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  EvidenceLanding,
  EvidenceLine,
  EvidenceWords,
} from "@workspace/ui-web/evidence-line";

const css = readFileSync(
  new URL(
    "../../../../../packages/ui/web/src/styles/evidence.css",
    import.meta.url,
  ),
  "utf8",
);

const [lead, order, label, name] = ["Order ", "4821", "Order number", "Sara"];

const draw = (props?: Partial<Parameters<typeof EvidenceLine>[0]>) =>
  renderToStaticMarkup(
    <EvidenceLine
      relation="Saved from the customer's words"
      message={
        <>
          {lead}
          <EvidenceWords>{order}</EvidenceWords>
        </>
      }
      record={
        <>
          <p>{label}</p>
          <EvidenceLanding>{order}</EvidenceLanding>
        </>
      }
      {...props}
    />,
  );

/** BRAND.md §4.4 */
describe("evidence line", () => {
  it("says the relation in text, between the message and the record", () => {
    const text = draw()
      .replace(/<[^>]*>/g, "|")
      .replace(/\|+/g, "|");
    expect(text).toBe(
      "|Order |4821|Saved from the customer&#x27;s words|Order number|4821|",
    );
    expect(draw()).toContain('<span class="sr-only">Saved');
  });

  it("marks only the kept words, and a result with the thin underline", () => {
    expect(draw().match(/<mark/g)).toHaveLength(2);
    expect(draw()).toContain("Order <mark>4821</mark>");
    expect(draw()).not.toContain("data-reached");
    expect(
      draw({ record: <EvidenceLanding isResult>{name}</EvidenceLanding> }),
    ).toContain('<mark data-reached="">');
  });

  it("passes the reply on its way to the record when there is no source", () => {
    const markup = draw({
      place: "no-source",
      reply: "No answer",
      detail: "Asked 4 times",
      footer: "Add",
    });
    const parts = ["message", "reply", "record", "detail", "footer"].map(
      (part) => markup.indexOf(`class="evidence-${part}"`),
    );
    expect(parts).not.toContain(-1);
    expect(parts).toEqual([...parts].sort((a, b) => a - b));
  });

  it("drops out of the bubble only when words follow the kept ones", () => {
    expect(draw({ place: "inbox" })).not.toContain("data-falls");
    expect(draw({ place: "inbox", hasWordsAfter: true })).toContain(
      "data-falls",
    );
  });

  it("keeps the record in one piece when there is no detail", () => {
    expect(draw({ place: "no-source", footer: "Add" })).toContain(
      'class="evidence-detail"',
    );
    expect(draw()).not.toContain("evidence-detail");
  });

  it("draws the fall from the bubble's foot, not from a line of text", () => {
    const falls = css.slice(
      css.indexOf("[data-falls] .evidence-message mark"),
      css.indexOf("(width < 1280px)"),
    );
    // Anchored to the mark, the run crosses the next line of the message.
    expect(falls).not.toMatch(/inset-block-start/);
    expect(falls).not.toMatch(/mark \{\s*position: relative/);
    expect(falls).toMatch(/inset-block-end: calc\(/);
  });

  it("moves only when motion is welcome, and mirrors with the page", () => {
    const gate = css.indexOf("(prefers-reduced-motion: no-preference)");
    expect(gate).toBeGreaterThan(0);
    expect(css.slice(0, gate)).not.toMatch(/\banimation:/);
    expect(css).toContain("cubic-bezier(0.4, 0, 0.2, 1)");
    expect(css).toContain("--evidence-time: 550ms");
    expect(css).toContain("--evidence-time: 500ms");
    // The token-drift gate takes sizes from the scale only.
    expect(css).not.toMatch(/font-size: *[\d.]/);
    // Only logical sides: a physical one would not turn in Arabic.
    expect(css).not.toMatch(/^\s*(left|right|margin-left|margin-right):/m);
    expect(css).toMatch(/forced-colors: active[^}]*text-decoration: underline/);
  });
});
