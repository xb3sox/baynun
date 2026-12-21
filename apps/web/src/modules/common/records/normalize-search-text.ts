/**
 * Arabic and Latin text compared without case, diacritics, tatweel or the
 * common letter variants (أ إ آ -> ا, ى -> ي, ة -> ه), so a query typed on
 * any keyboard finds the same entry.
 */
export const normalizeSearchText = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[̀-ًͯ-ٰٟـ​-‏]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();
