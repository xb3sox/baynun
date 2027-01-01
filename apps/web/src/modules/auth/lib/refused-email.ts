import * as z from "zod";

const KEY = "baynun:refused-email";

/** The address a refused sign-up used, once this page has read it. */
let shown: string | undefined;

/**
 * An uninvited address, on its way to the page that says so. It stays in this
 * tab and never enters the page's address, where logs and history keep it.
 */
export const keepRefusedEmail = (email: string) => {
  try {
    sessionStorage.setItem(KEY, email);
  } catch {
    // Storage is blocked: the page says "this email" instead.
  }
};

/**
 * Taken out as it is read: a later refusal that knows no address (a provider's)
 * must not show this one. Every refusal loads its page anew, so the copy in
 * memory never outlives its own.
 */
export const readRefusedEmail = () => {
  if (shown !== undefined) return shown;
  shown = "";
  try {
    shown = z.email().safeParse(sessionStorage.getItem(KEY)).data ?? "";
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was kept either.
  }
  return shown;
};
