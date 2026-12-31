import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { addChips } from "@workspace/ui-web/chips-input";
import { ChoiceChips } from "@workspace/ui-web/choice-chips";
import { DetailList, DetailRow } from "@workspace/ui-web/detail-list";
import {
  AppliedFilters,
  countFilters,
  removeFilter,
} from "@workspace/ui-web/filter-menu";
import {
  RecordCell,
  RecordLink,
  RecordList,
  RecordRow,
} from "@workspace/ui-web/record-list";
import { SaveBar } from "@workspace/ui-web/save-bar";
import { Segmented, SegmentedLink } from "@workspace/ui-web/segmented";
import { ShareBar } from "@workspace/ui-web/share-bar";
import { StatusDot } from "@workspace/ui-web/status-dot";
import { Step, StepList } from "@workspace/ui-web/step-list";

import { AppliesTag } from "./forms/applies-tag";
import { WorkspaceLogo } from "./records/workspace-logo";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const NOTHING = () => undefined;
const NAME = "Support";
const LIVE = "Live";
const onlyDots = (text: string) => (text.includes(".") ? text : null);
const CHOICES = [
  { value: "week", label: "Last 7 days" },
  { value: "month", label: "Last 30 days" },
] as const;

describe("filters", () => {
  const value = { channel: ["web", "whatsapp"], status: ["new"] };

  it("count groups, not values", () => {
    expect(countFilters(value)).toBe(2);
    expect(countFilters({ status: [] })).toBe(0);
  });

  it("drop one value, and the group with its last value", () => {
    expect(removeFilter(value, "channel", "web")).toEqual({
      channel: ["whatsapp"],
      status: ["new"],
    });
    expect(removeFilter(value, "status", "new")).toEqual({
      channel: ["web", "whatsapp"],
    });
  });

  it("name what each chip removes, and take no room when nothing is on", () => {
    const render = (labels: readonly string[]) =>
      renderToStaticMarkup(
        <AppliedFilters
          filters={labels.map((label) => ({
            key: label,
            label,
            onRemove: NOTHING,
          }))}
          removeLabel={(label) => `Remove filter: ${label}`}
          clearLabel="Clear all"
          onClear={NOTHING}
        />,
      );
    expect(render([])).toBe("");
    expect(render(["Status: New"])).toContain(
      'aria-label="Remove filter: Status: New"',
    );
  });
});

describe("chips input", () => {
  it("splits on both commas, trims and drops repeats", () => {
    expect(addChips(["a"], " b , a ، c ")).toEqual(["a", "b", "c"]);
  });

  it("keeps the text when one entry is refused or nothing was typed", () => {
    expect(addChips([], "a.sa,nope", onlyDots)).toBeNull();
    expect(addChips([], "  ")).toBeNull();
  });

  it("stops at the limit", () => {
    expect(addChips(["a"], "b,c", undefined, 2)).toEqual(["a", "b"]);
  });
});

describe("choices", () => {
  it("are radio groups with a name and one checked option", () => {
    for (const html of [
      renderToStaticMarkup(
        <Segmented
          label="Period"
          options={CHOICES}
          value="week"
          onChange={NOTHING}
        />,
      ),
      renderToStaticMarkup(
        <ChoiceChips
          label="Period"
          options={CHOICES}
          value="week"
          onChange={NOTHING}
        />,
      ),
    ]) {
      expect(html).toMatch(/role="radiogroup"[^>]*aria-label="Period"/);
      expect(html.match(/role="radio"/g)).toHaveLength(2);
      expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    }
  });

  it("mark the current page on links", () => {
    expect(
      renderToStaticMarkup(
        <SegmentedLink href="/a" isCurrent>
          A
        </SegmentedLink>,
      ),
    ).toContain('aria-current="page"');
  });
});

describe("rows", () => {
  it("give a detail list a term and a value side by side", () => {
    expect(
      renderToStaticMarkup(
        <DetailList>
          <DetailRow label="Phone">1</DetailRow>
        </DetailList>,
      ),
    ).toMatch(/^<dl[^>]*><div[^>]*><dt[^>]*>Phone<\/dt><dd/);
  });

  it("keep records one list, each cell with its column's name", () => {
    const html = renderToStaticMarkup(
      <RecordList columns="1fr 1fr" headers={["Agent", "Status"]}>
        <RecordRow>
          <RecordLink href="/a">{NAME}</RecordLink>
          <RecordCell label="Status">{LIVE}</RecordCell>
        </RecordRow>
      </RecordList>,
    );
    expect(html.match(/<ul/g)).toHaveLength(1);
    expect(html).toContain('<span class="sr-only">Status: </span>Live');
    expect(html).toContain('aria-hidden="true"');
  });

  it("say a state in words beside its dot", () => {
    expect(
      renderToStaticMarkup(<StatusDot tone="success">{LIVE}</StatusDot>),
    ).toContain("Live");
  });

  it("mark the current step and read out a done one", () => {
    const html = renderToStaticMarkup(
      <StepList>
        <Step state="done" stateLabel="Done" number={1} title="Create" />
        <Step state="current" number={2} title="Test" />
      </StepList>,
    );
    expect(html.match(/aria-current="step"/g)).toHaveLength(1);
    expect(html).toContain('<span class="sr-only">, Done</span>');
  });

  it("never draw a share outside its track", () => {
    expect(
      renderToStaticMarkup(<ShareBar label="Web" value="140%" percent={140} />),
    ).toContain("width:100%");
  });
});

describe("save bar", () => {
  const bar = (isDirty: boolean) =>
    renderToStaticMarkup(
      <SaveBar
        isDirty={isDirty}
        message="Unsaved changes"
        saveLabel="Save changes"
        discardLabel="Discard"
        onSave={NOTHING}
        onDiscard={NOTHING}
      />,
    );

  it("shows only while something changed, in a region that is always there", () => {
    expect(bar(false)).toContain('role="status"');
    expect(bar(false)).not.toContain("Save changes");
    expect(bar(true)).toContain("Save changes");
    expect(bar(true)).toContain("Discard");
  });
});

describe("applies tag", () => {
  it("is amber only while something really waits to be published", () => {
    const saved = renderToStaticMarkup(<AppliesTag when="saved" />);
    const published = renderToStaticMarkup(<AppliesTag when="published" />);
    const waiting = renderToStaticMarkup(
      <AppliesTag when="published" isWaiting />,
    );
    expect(saved).toContain("ui.liveWhenSaved");
    expect(saved).toContain('data-tone="neutral"');
    expect(published).toContain("ui.liveWhenPublished");
    expect(published).toContain('data-tone="neutral"');
    expect(waiting).toContain("ui.needsPublishing");
    expect(waiting).toContain('data-tone="warning"');
  });
});

const logo = (name: string) =>
  renderToStaticMarkup(<WorkspaceLogo name={name} />);
const toneOf = (html: string) => /tone-\d/.exec(html)?.[0];

describe("workspace logo", () => {
  it("shows the first letter, whole in Arabic and in emoji", () => {
    expect(logo("noor clinic")).toContain(">N<");
    expect(logo(" عيادة النخيل")).toContain(">ع<");
    expect(logo("🌴 Nakheel")).toContain(">🌴<");
    expect(logo("")).toContain(">?<");
  });

  it("keeps one colour per workspace and is hidden from screen readers", () => {
    expect(toneOf(logo("Noor"))).toBe(toneOf(logo("Noor")));
    expect(toneOf(logo("Noor"))).not.toBe(toneOf(logo("Noos")));
    expect(logo("Noor")).toContain('aria-hidden="true"');
  });
});
