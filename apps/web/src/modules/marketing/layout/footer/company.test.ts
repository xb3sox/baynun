import { describe, expect, it } from "vitest";

import { getCompanyIdentity } from "./company";

const full = {
  ZATCA_SELLER_NAME_AR: "شركة بينون",
  ZATCA_SELLER_NAME_EN: "Baynun Co.",
  ZATCA_SELLER_CR_NUMBER: "1010101010",
  ZATCA_SELLER_VAT_NUMBER: "300000000000003",
  ZATCA_SELLER_ADDRESS_LINE_1: "طريق الملك فهد",
  ZATCA_SELLER_CITY: "الرياض",
  ZATCA_SELLER_POSTAL_CODE: "12345",
  CONTACT_EMAIL: "support@example.com",
};

describe("getCompanyIdentity", () => {
  it("returns every identifier when set, name in the page language", () => {
    expect(getCompanyIdentity(full, "ar")).toEqual({
      legalName: "شركة بينون",
      crNumber: "1010101010",
      vatNumber: "300000000000003",
      address: "طريق الملك فهد، الرياض 12345",
      supportEmail: "support@example.com",
    });
    expect(getCompanyIdentity(full, "en").legalName).toBe("Baynun Co.");
    expect(getCompanyIdentity(full, "en").address).toBe(
      "طريق الملك فهد, الرياض 12345",
    );
  });

  it("falls back to the other name and leaves unset values null", () => {
    const identity = getCompanyIdentity(
      { ZATCA_SELLER_NAME_AR: "شركة بينون", ZATCA_SELLER_VAT_NUMBER: "  " },
      "en",
    );
    expect(identity).toEqual({
      legalName: "شركة بينون",
      crNumber: null,
      vatNumber: null,
      address: null,
      supportEmail: null,
    });
  });
});
