import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const DASHBOARD = join(SRC, "app/[locale]/dashboard");

/**
 * Routes that keep their own header on purpose (docs/DESIGN.md, App system):
 * the inbox is a two-pane app whose `h1` sits in the list pane.
 */
const EXCEPTIONS = new Set([
  "[organization]/inbox/page.tsx",
  "[organization]/inbox/[conversationId]/page.tsx",
]);

const HEADER = /<(PageHeader|SettingsHeading)\b/;

const listPages = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listPages(path);
    return entry.name === "page.tsx" ? [path] : [];
  });

/** The files the rule looks through: the real ones, or a made-up few. */
interface Files {
  readonly has: (path: string) => boolean;
  readonly read: (path: string) => string;
}

const DISK: Files = {
  has: existsSync,
  read: (path) => readFileSync(path, "utf8"),
};

const resolveModule = (
  specifier: string,
  from: string,
  files: Files,
): string | undefined => {
  const base = specifier.startsWith("~/")
    ? join(SRC, specifier.slice(2))
    : join(dirname(from), specifier);
  return [
    `${base}.tsx`,
    `${base}.ts`,
    join(base, "index.tsx"),
    join(base, "index.ts"),
  ].find(files.has);
};

/** `ChannelsView` and then `ChannelsFrame`: no page hides it deeper. */
const PAGE_DEPTH = 2;
/** `AgentWorkspace` and then `AgentNav`: no layout hides it deeper. */
const LAYOUT_DEPTH = 2;

/**
 * The file draws the header, or a component it draws does. An import alone
 * does not count: the component has to be in the JSX.
 */
const drawsHeader = (file: string, files: Files, depth: number): boolean => {
  const source = files.read(file);
  if (HEADER.test(source)) return true;
  if (depth === 0) return false;
  const imports = [
    ...source.matchAll(/import \{([^}]+)\} from "((?:~\/modules|\.)[^"]+)"/g),
  ];
  return imports.some(([, names = "", specifier = ""]) => {
    const isDrawn = names
      .split(",")
      // A skeleton stands in for the header only while the page loads.
      .map((name) => name.trim())
      .filter((name) => /^[A-Z]/.test(name) && !name.endsWith("Skeleton"))
      .some((name) => new RegExp(`<${name}\\b`).test(source));
    const next = isDrawn ? resolveModule(specifier, file, files) : undefined;
    return next ? drawsHeader(next, files, depth - 1) : false;
  });
};

const usesPageHeader = (page: string, files: Files = DISK): boolean =>
  drawsHeader(page, files, PAGE_DEPTH);

/** A layout between the page and the dashboard's own draws the header. */
const layoutHasHeader = (page: string, files: Files = DISK): boolean => {
  for (
    let dir = dirname(page);
    dir.length > DASHBOARD.length;
    dir = dirname(dir)
  ) {
    const layout = join(dir, "layout.tsx");
    if (files.has(layout) && drawsHeader(layout, files, LAYOUT_DEPTH)) {
      return true;
    }
  }
  return false;
};

const hasHeader = (page: string, files: Files = DISK): boolean =>
  usesPageHeader(page, files) || layoutHasHeader(page, files);

/** A page that only redirects renders no component. */
const isRedirectOnly = (page: string): boolean => {
  const source = readFileSync(page, "utf8");
  return /\bredirect\(/.test(source) && !/<[A-Z]/.test(source);
};

describe("PageHeader coverage (#287)", () => {
  const pages = listPages(DASHBOARD).map((page) => ({
    page,
    route: relative(DASHBOARD, page).replaceAll("\\", "/"),
  }));

  it("finds the dashboard routes", () => {
    expect(pages.length).toBeGreaterThan(20);
  });

  it("uses PageHeader on every dashboard route", () => {
    const missing = pages
      .filter(({ route }) => !EXCEPTIONS.has(route))
      .filter(({ page }) => !isRedirectOnly(page) && !hasHeader(page))
      .map(({ route }) => route);
    expect(missing).toEqual([]);
  });

  it("keeps every exception a real route", () => {
    const routes = new Set(pages.map(({ route }) => route));
    expect([...EXCEPTIONS].filter((route) => !routes.has(route))).toEqual([]);
  });

  it("takes the header from the agent layout and from no other", () => {
    const layouts = [
      ...new Set(
        pages
          .filter(({ page }) => layoutHasHeader(page))
          .map(({ route }) => route.split("/").slice(0, 3).join("/")),
      ),
    ];
    expect(layouts).toEqual(["[organization]/agents/[agentId]"]);
  });
});

describe("the rule itself", () => {
  const page = join(DASHBOARD, "things/[thingId]/page.tsx");
  const layout = join(DASHBOARD, "things/[thingId]/layout.tsx");
  const frame = join(SRC, "modules/things/frame.tsx");
  const nav = join(SRC, "modules/things/nav.tsx");
  const check = (tree: Record<string, string>) =>
    hasHeader(page, {
      has: (path) => path in tree,
      read: (path) => tree[path] ?? "",
    });
  const BODY = `export default () => <p>Things</p>;`;
  const LAYOUT = `import { Frame } from "~/modules/things/frame";
    export default ({ children }) => <Frame>{children}</Frame>;`;
  const FRAME = `import { Nav } from "./nav";
    export const Frame = ({ children }) => <div><Nav />{children}</div>;`;

  it("fails a page with no header anywhere", () => {
    expect(check({ [page]: BODY })).toBe(false);
    expect(
      check({
        [page]: BODY,
        [layout]: LAYOUT,
        [frame]: FRAME,
        [nav]: `export const Nav = () => <nav />;`,
      }),
    ).toBe(false);
  });

  it("passes a header the parent layout draws", () => {
    expect(
      check({
        [page]: BODY,
        [layout]: LAYOUT,
        [frame]: FRAME,
        [nav]: `export const Nav = () => <PageHeader title="Things" />;`,
      }),
    ).toBe(true);
  });

  it("follows the page through its view and frame, and no deeper", () => {
    const PAGE = `import { Frame } from "~/modules/things/frame";
      export default () => <Frame />;`;
    const NAV = `export const Nav = () => <PageHeader title="Things" />;`;
    expect(check({ [page]: PAGE, [frame]: FRAME, [nav]: NAV })).toBe(true);
    // Imported by the frame, but not in what it draws.
    expect(
      check({
        [page]: PAGE,
        [frame]: `import { Nav } from "./nav";
          export const Frame = () => <div />;`,
        [nav]: NAV,
      }),
    ).toBe(false);
    expect(
      check({
        [page]: PAGE,
        [frame]: FRAME,
        [nav]: `import { Deep } from "./deep";
          export const Nav = () => <Deep />;`,
        [join(SRC, "modules/things/deep.tsx")]:
          `export const Deep = () => <PageHeader title="Things" />;`,
      }),
    ).toBe(false);
  });

  it("fails a header that is imported but never drawn, or beside the page", () => {
    const NAV = `export const Nav = () => <PageHeader title="Things" />;`;
    expect(
      check({
        [page]: BODY,
        [layout]: `import { Nav } from "~/modules/things/nav";
          export default ({ children }) => children;`,
        [nav]: NAV,
      }),
    ).toBe(false);
    expect(
      check({
        [page]: BODY,
        [join(DASHBOARD, "others/layout.tsx")]:
          `export default () => <PageHeader title="Others" />;`,
      }),
    ).toBe(false);
  });
});
