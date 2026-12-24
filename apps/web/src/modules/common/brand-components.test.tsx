import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { badgeVariants } from "@workspace/ui-web/badge";
import { Bubble, BubbleContent } from "@workspace/ui-web/bubble";
import { buttonVariants } from "@workspace/ui-web/button";
import { Chip } from "@workspace/ui-web/chip";
import { EmptyState } from "@workspace/ui-web/empty-state";
import { InputGroupButton } from "@workspace/ui-web/input-group";
import { SourcePill } from "@workspace/ui-web/source-pill";

/** BRAND.md §4.5: the look every shared part draws. */
const classes = (value: string) => value.split(/\s+/);

const LABEL = "All";

const PHONE_TARGET = "max-md:min-h-11";

describe("buttons", () => {
  it("are 40 px in the app, 48 px on the site and 44 px on phones", () => {
    expect(classes(buttonVariants())).toContain("h-10");
    expect(classes(buttonVariants({ size: "sm" }))).toContain("h-10");
    expect(classes(buttonVariants({ size: "lg" }))).toContain("h-12");
    for (const size of ["default", "sm", "xs", "icon", "icon-sm"] as const) {
      expect(classes(buttonVariants({ size }))).toContain(PHONE_TARGET);
    }
  });

  it("mix 10% paper into the main button on hover, at weight 600", () => {
    const main = classes(buttonVariants());
    expect(main).toContain("hover:bg-primary-hover");
    expect(main).toContain("font-semibold");
  });

  it("draw the second button with a control edge, no fill and sand hover", () => {
    const second = classes(buttonVariants({ variant: "outline" }));
    expect(second).toEqual(
      expect.arrayContaining([
        "border-input",
        "bg-transparent",
        "font-medium",
        "hover:bg-secondary",
      ]),
    );
    expect(second).not.toContain("shadow-xs");
  });

  it("draw the band button in paper, 64 px tall and 56 px on phones", () => {
    expect(classes(buttonVariants({ variant: "band", size: "band" }))).toEqual(
      expect.arrayContaining(["h-16", "max-md:h-14", "hover:bg-accent"]),
    );
  });
});

describe("button in a field", () => {
  it("can be 44 px on phones when its caller asks", () => {
    // Hosted chat's send button. A phone-only size would win over size-11.
    const markup = renderToStaticMarkup(
      <InputGroupButton size="icon-sm" className="size-11">
        {LABEL}
      </InputGroupButton>,
    );
    expect(markup).toContain("size-11");
    expect(markup).not.toMatch(/max-md:(size|h|w)-/);
  });
});

describe("chat bubble", () => {
  it("takes a text size from its caller", () => {
    const own = renderToStaticMarkup(<BubbleContent>{LABEL}</BubbleContent>);
    const small = renderToStaticMarkup(
      <BubbleContent className="text-sm">{LABEL}</BubbleContent>,
    );
    expect(own).toContain("type-message");
    expect(small).toContain("text-sm");
    expect(small).not.toContain("type-message");
  });
});

describe("forced colours", () => {
  it.each(["default", "secondary", "destructive", "band"] as const)(
    "draws an edge around the filled %s button",
    (variant) => {
      expect(classes(buttonVariants({ variant }))).toContain(
        "forced-colors:border",
      );
    },
  );
});

describe("tags, chips and the source pill", () => {
  it("draws a tag 22 px tall with a control edge and 4 px corners", () => {
    const tag = classes(badgeVariants({ variant: "outline" }));
    expect(tag).toEqual(
      expect.arrayContaining([
        "min-h-5.5",
        "rounded-sm",
        "border-input",
        "font-semibold",
      ]),
    );
  });

  it("draws a chip round, filled with accent when selected", () => {
    const chip = renderToStaticMarkup(<Chip aria-pressed>{LABEL}</Chip>);
    expect(chip).toContain('aria-pressed="true"');
    expect(chip).toContain("rounded-full");
    expect(chip).toContain("border-input");
    expect(chip).toContain("aria-pressed:bg-accent");
  });

  it("shows only the page icon and the name in a source pill", () => {
    const pill = renderToStaticMarkup(<SourcePill name="Shipping" />);
    expect(pill.replace(/<[^>]*>/g, "")).toBe("Shipping");
    expect(pill).toContain("<svg");
    expect(pill).toContain("h-11");
    expect(pill).toContain("rounded-full");
    expect(pill).toMatch(/^<span/);
    expect(
      renderToStaticMarkup(<SourcePill name="Shipping" onClick={() => null} />),
    ).toMatch(/^<button/);
  });
});

describe("chat bubble", () => {
  it.each(["start", "end"] as const)(
    "%s: 14 px with the small corner at the top on the speaker's side",
    (align) => {
      const markup = renderToStaticMarkup(
        <Bubble align={align}>
          <BubbleContent dir="auto">{LABEL}</BubbleContent>
        </Bubble>,
      );
      expect(markup).toContain("rounded-bubble");
      expect(markup).toContain(`bubble-corner-${align}`);
      // Logical corners would follow the text (dir="auto"), not the speaker.
      expect(markup).not.toMatch(/rounded-(ss|se|es|ee)-/);
    },
  );
});

describe("empty state", () => {
  it("has no card, tile or illustration", () => {
    const markup = renderToStaticMarkup(
      <EmptyState icon="i" title="Contacts appear here" />,
    );
    expect(markup).not.toContain("border-dashed");
    expect(markup).not.toContain("bg-accent");
    expect(markup).toContain('data-slot="empty-state"');
  });
});
