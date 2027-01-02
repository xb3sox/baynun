"use client";

import { useParams } from "next/navigation";
import { useEffect } from "react";

import { signedOut, signInPathFromHere } from "./sign-in-path";

/**
 * For a layout that finds nobody signed in. A layout on the server does not
 * know the page's address, so the browser makes the move. Signing out renders
 * it too, for a moment, on the way to another page.
 */
export function SignInRedirect() {
  const { locale } = useParams<{ locale?: string }>();
  useEffect(() => {
    if (signedOut.onPurpose) return;
    window.location.replace(signInPathFromHere(locale));
  }, [locale]);
  return null;
}
