import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { isolate } from "~/modules/common/records/format";

import { HostText } from "./host-text";

it("keeps a website address in one piece, and every word in its place", () => {
  const html = renderToStaticMarkup(
    <HostText>{`Couldn't read ${isolate("noura-abayas.example.com")} yet`}</HostText>,
  );
  expect(html).toContain(">noura-abayas.example.com</bdi> yet");
  expect(html.match(/<bdi/g)).toHaveLength(1);
  expect(renderToStaticMarkup(<HostText>{"Your agent"}</HostText>)).toBe(
    "Your agent",
  );
});
