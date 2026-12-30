import { describe, expect, it } from "vitest";

import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";

import { arrangePalette, filterPaletteEntries, menuToEntries } from "./entries";

import type { Menu } from "../sidebar/types";
import type { PaletteEntry } from "./entries";

const entry = (label: string, hint?: string): PaletteEntry => ({
  id: label,
  label,
  href: `/${label}`,
  group: "navigate",
  hint,
});

const labels = (entries: PaletteEntry[]) => entries.map((e) => e.label);

describe("normalizeSearchText", () => {
  it("folds case, diacritics and Arabic letter variants", () => {
    expect(normalizeSearchText("  Inbox ")).toBe("inbox");
    expect(normalizeSearchText("Café")).toBe("cafe");
    expect(normalizeSearchText("الإعدادات")).toBe(
      normalizeSearchText("الاعدادات"),
    );
    expect(normalizeSearchText("مُحَادَثَة")).toBe("محادثه");
    expect(normalizeSearchText("مسـاعد")).toBe("مساعد");
  });
});

describe("filterPaletteEntries", () => {
  const all = [
    entry("Home"),
    entry("Inbox"),
    entry("Agents"),
    entry("Leads", "Customers"),
    entry("Appointments", "Customers"),
    entry("Support Bot"),
  ];

  it("returns everything in order for an empty query", () => {
    expect(labels(filterPaletteEntries(all, "  "))).toEqual(labels(all));
  });

  it("matches case-insensitively and by the parent hint", () => {
    expect(labels(filterPaletteEntries(all, "INB"))).toEqual(["Inbox"]);
    expect(labels(filterPaletteEntries(all, "customers"))).toEqual([
      "Leads",
      "Appointments",
    ]);
  });

  it("requires every word to match", () => {
    expect(labels(filterPaletteEntries(all, "support bot"))).toEqual([
      "Support Bot",
    ]);
    expect(filterPaletteEntries(all, "support inbox")).toEqual([]);
  });

  it("ranks prefix matches before word and substring matches", () => {
    const list = [
      entry("Bot support"),
      entry("Supporting"),
      entry("My support"),
    ];
    expect(labels(filterPaletteEntries(list, "support"))).toEqual([
      "Supporting",
      "Bot support",
      "My support",
    ]);
  });

  it("finds Arabic entries with variant spellings", () => {
    const arabic = [entry("الإعدادات"), entry("صندوق الوارد")];
    expect(labels(filterPaletteEntries(arabic, "اعدادات"))).toEqual([
      "الإعدادات",
    ]);
    expect(labels(filterPaletteEntries(arabic, "الوارد"))).toEqual([
      "صندوق الوارد",
    ]);
  });

  it("returns nothing when nothing matches", () => {
    expect(filterPaletteEntries(all, "zzz")).toEqual([]);
  });
});

describe("arrangePalette", () => {
  const of = (group: PaletteEntry["group"], ...names: string[]) =>
    names.map((name) => ({ ...entry(name), group }));
  const everything = [
    ...of("actions", "Invite a teammate", "Create", "Settings", "News", "Help"),
    ...of("macros", "Close and thank", "Inbox zero"),
    ...of("customers", "Sara"),
    ...of("conversations", "Omar inbox"),
    ...of("agents", "Inbox helper"),
    ...of("navigate", "Home", "Inbox", "Team"),
  ];
  const shown = (query: string) =>
    arrangePalette(everything, query).flatMap((group) => labels(group.entries));

  it("a page always comes before an action", () => {
    // "Team" is a page, and a word in an action listed ahead of it.
    expect(shown("team")).toEqual(["Team", "Invite a teammate", "Sara"]);
    expect(shown("inbox")[0]).toBe("Inbox");
  });

  it("opens on the pages, then the conversations, which typing replaces", () => {
    const withoutMacros = everything.filter(({ group }) => group !== "macros");
    const first = arrangePalette(withoutMacros, "").filter(
      ({ entries }) => entries.length > 0,
    );
    expect(first[0]?.group).toBe("navigate");
    expect(first[1]?.group).toBe("conversations");
    expect(shown("omar")).not.toContain("Omar inbox");
  });

  it("puts what loads late below what is there at once", () => {
    // Enter must never open a row that slid in above the one a person saw.
    const late = new Set(["macros", "conversations", "agents", "customers"]);
    const isLate = (item: PaletteEntry) => late.has(item.group);
    for (const query of ["", "inbox", "team", "invite", "a"]) {
      const before = arrangePalette(
        everything.filter((item) => !isLate(item)),
        query,
      ).flatMap((group) => group.entries);
      const after = arrangePalette(everything, query).flatMap(
        (group) => group.entries,
      );
      expect(after[0]).toEqual(before[0]);
      // Typed, the whole start of the list stays, down to the last row.
      if (query) expect(after.slice(0, before.length)).toEqual(before);
    }
    expect(shown("team").at(-1)).toBe("Sara");
  });

  it("keeps the pages below settings for when they are typed", () => {
    const pages = [
      entry("Home"),
      { ...entry("Billing", "Settings"), isTypedOnly: true },
    ];
    const at = (query: string) =>
      arrangePalette(pages, query).flatMap((group) => labels(group.entries));
    expect(at("")).toEqual(["Home"]);
    expect(at("bill")).toEqual(["Billing"]);
    expect(at("settings")).toEqual(["Billing"]);
  });

  it("leaves out the page that is open, until its name is typed", () => {
    const at = (query: string) =>
      arrangePalette(everything, query, "/Home").flatMap((group) =>
        labels(group.entries),
      );
    expect(at("").slice(0, 2)).toEqual(["Inbox", "Team"]);
    expect(at("")).not.toContain("Home");
    expect(at("home")).toContain("Home");
    // Nor does it come back as an action.
    const account = [...of("navigate", "Account"), ...of("actions", "Account")];
    expect(
      arrangePalette(account, "", "/Account").flatMap(({ entries }) => entries),
    ).toEqual([]);
  });

  it("macros follow the pages, and lead when what is typed names none", () => {
    expect(shown("").slice(0, 4)).toEqual([
      "Home",
      "Inbox",
      "Team",
      "Close and thank",
    ]);
    expect(shown("thank")[0]).toBe("Close and thank");
  });

  it("shows only the first four actions until something is typed", () => {
    expect(shown("")).toContain("News");
    expect(shown("")).not.toContain("Help");
    expect(shown("help")).toContain("Help");
  });

  it("opens without listing a page again as an action", () => {
    const account = [...of("navigate", "Account"), ...of("actions", "Account")];
    const groups = (query: string) =>
      arrangePalette(account, query)
        .filter(({ entries }) => entries.length > 0)
        .map(({ group }) => group);
    expect(groups("")).toEqual(["navigate"]);
    expect(groups("account")).toEqual(["navigate", "actions"]);
  });

  it("keeps customers the server found, whatever they are called", () => {
    expect(shown("+966")).toEqual(["Sara"]);
  });
});

describe("menuToEntries", () => {
  const menu: Menu = [
    {
      items: [
        { title: "home", href: "/d/acme", icon: null },
        {
          title: "customers",
          href: "/d/acme/leads",
          icon: null,
          menu: [
            {
              items: [
                { title: "leads", href: "/d/acme/leads", icon: null },
                {
                  title: "appointments",
                  href: "/d/acme/appointments",
                  icon: null,
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  it("flattens groups into destinations and keeps the parent as a hint", () => {
    const entries = menuToEntries(menu, (title) => title.toUpperCase());
    expect(entries.map((e) => [e.label, e.hint, e.href])).toEqual([
      ["HOME", undefined, "/d/acme"],
      ["LEADS", "CUSTOMERS", "/d/acme/leads"],
      ["APPOINTMENTS", "CUSTOMERS", "/d/acme/appointments"],
    ]);
  });

  it("lists sub-nav pages (Settings) the same way", () => {
    const entries = menuToEntries(
      [
        {
          items: [
            {
              title: "settings",
              href: "/d/acme/settings",
              icon: null,
              exact: false,
              pages: [
                { title: "workspace", href: "/d/acme/settings", icon: null },
                { title: "team", href: "/d/acme/settings/team", icon: null },
              ],
            },
          ],
        },
      ],
      (title) => title,
    );
    expect(entries.map((e) => [e.label, e.hint, e.href])).toEqual([
      ["workspace", "settings", "/d/acme/settings"],
      ["team", "settings", "/d/acme/settings/team"],
    ]);
    // Settings keeps its place in the list the window opens on.
    const at = (query: string) =>
      arrangePalette(entries, query)
        .flatMap((group) => group.entries)
        .map((e) => [e.label, e.hint]);
    expect(at("")).toEqual([["settings", undefined]]);
    expect(at("settings")).toEqual([
      ["workspace", "settings"],
      ["team", "settings"],
    ]);
  });
});
