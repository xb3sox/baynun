import { afterEach, describe, expect, it } from "vitest";
import * as z from "zod";

import { getValidationLocale } from "./index";

const message = (locale?: string) => {
  z.config(getValidationLocale(locale)());
  return z.string().safeParse(1).error?.issues[0]?.message;
};

describe("getValidationLocale (#97)", () => {
  afterEach(() => {
    z.config(getValidationLocale("en")());
  });

  it("gives Arabic zod messages for ar", () => {
    expect(message("ar")).toMatch(/[؀-ۿ]/);
  });

  it("gives English for en and for unknown locales", () => {
    expect(message("en")).toMatch(/^Invalid input/);
    expect(message("sk")).toMatch(/^Invalid input/);
    expect(message()).toMatch(/^Invalid input/);
  });
});
