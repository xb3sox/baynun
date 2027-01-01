import { numberLocale } from "@workspace/i18n";

/**
 * A price in the minor unit as its number and its currency, on the side the
 * language writes it: "SAR 149", «149 ر.س». The headline price sets the two in
 * different sizes. Arabic drops the full stop after «ر.س». Dollars are a bare
 * "$": beside Arabic, "US$" turns into "$US".
 */
export const priceParts = (
  amount: number,
  currency: string,
  locale: string,
) => {
  const parts = new Intl.NumberFormat(numberLocale(locale), {
    numberingSystem: "latn",
    style: "currency",
    currency,
    minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
  }).formatToParts(amount / 100);
  const unitAt = parts.findIndex((part) => part.type === "currency");
  const numberAt = parts.findIndex((part) => part.type === "integer");
  const unit = parts[unitAt]?.value.replace(/\.$|^US(?=\$$)/, "") ?? currency;
  const number = parts
    .filter(({ type }) =>
      ["integer", "group", "decimal", "fraction"].includes(type),
    )
    .map((part) => part.value)
    .join("");
  return {
    number,
    unitBefore: unitAt < numberAt ? unit : null,
    unitAfter: unitAt < numberAt ? null : unit,
  };
};
