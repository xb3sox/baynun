/* eslint-disable i18next/no-literal-string */
"use client";

import { useEffect, useTransition } from "react";

import { captureException } from "@workspace/monitoring-web";
import { BRAND } from "@workspace/shared/constants";

// The theme's own colours. Light or dark follows the device. A browser that
// does not know `light-dark()` skips these and keeps its own.
const INK = "light-dark(#17171c, #f2f2f5)";
const SOFT_INK = "light-dark(#5f606c, #a4a5b1)";
const PAGE = "light-dark(#fcfcfd, #111114)";
const CARD = "light-dark(#ffffff, #19191e)";
const EDGE = "light-dark(#d7d7dc, #303036)";
const PRIMARY = "light-dark(#3a34c0, #9a97ff)";
const ON_PRIMARY = "light-dark(#ffffff, #100c40)";

/** Not 600: Windows has no Arabic of that weight and draws it thin. */
const BOLD = 700;

const BUTTON = {
  boxSizing: "border-box",
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  minHeight: 44,
  padding: "0 16px",
  borderRadius: 8,
  font: "inherit",
  fontWeight: BOLD,
  outlineColor: PRIMARY,
  outlineOffset: 2,
} as const;

export default function GlobalError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const [isRetrying, startRetry] = useTransition();
  const { digest } = error;

  useEffect(() => {
    captureException(error);
  }, [error]);

  // Outside every provider, so no theme, fonts or i18n: Arabic first, English
  // second. Never render error.message or error.stack: they can leak internals.
  return (
    <html lang="ar" dir="rtl" style={{ colorScheme: "light dark" }}>
      <body
        style={{
          margin: 0,
          background: PAGE,
          color: INK,
          font: '14px/1.5 system-ui, "Segoe UI", Tahoma, Arial, sans-serif',
          textAlign: "center",
        }}
      >
        <title>تعذّر عرض هذه الصفحة</title>
        {/* The layout's own is gone with it: a phone would show a tiny page. */}
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <main
          style={{
            minHeight: "100dvh",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            padding: "40px 16px",
          }}
        >
          {/* A file, since this page's code loads with every other page. */}
          {/* oxlint-disable-next-line nextjs/no-img-element */}
          <img
            src="/images/logo-ar.svg"
            alt={BRAND.nameAr}
            width={82}
            height={32}
          />
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 20,
              padding: "40px 0",
            }}
          >
            <div>
              <h1 style={{ margin: "0 0 4px", fontSize: 22, fontWeight: BOLD }}>
                تعذّر عرض هذه الصفحة
              </h1>
              {/* The same words again, so they step back. */}
              <p
                lang="en"
                dir="ltr"
                style={{
                  margin: 0,
                  color: SOFT_INK,
                  fontSize: 16,
                  fontWeight: 500,
                }}
              >
                We could not show this page
              </p>
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "center",
                gap: 8,
              }}
            >
              <button
                type="button"
                // Not `disabled`: a browser takes the focus from those.
                aria-disabled={isRetrying}
                onClick={() => {
                  if (!isRetrying) startRetry(retry);
                }}
                style={{
                  ...BUTTON,
                  border: 0,
                  background: PRIMARY,
                  color: ON_PRIMARY,
                  cursor: isRetrying ? "progress" : "pointer",
                }}
              >
                {isRetrying ? "جارٍ إعادة المحاولة" : "إعادة المحاولة"} ·{" "}
                <span lang="en">
                  {isRetrying ? "Trying again" : "Try again"}
                </span>
              </button>
              {/* Loads the site afresh: the app that a link would use is gone. */}
              {/* oxlint-disable-next-line nextjs/no-html-link-for-pages */}
              <a
                href="/"
                style={{
                  ...BUTTON,
                  border: `1px solid ${EDGE}`,
                  background: CARD,
                  color: INK,
                  textDecoration: "none",
                }}
              >
                الرئيسية · <span lang="en">Home</span>
              </a>
            </div>
            <div style={{ color: SOFT_INK, fontSize: 13, textWrap: "balance" }}>
              {digest && (
                <p style={{ margin: "0 0 12px" }}>
                  رمز المرجع · <span lang="en">Reference</span>
                  <br />
                  <code dir="ltr" style={{ color: INK, fontSize: 14 }}>
                    {digest}
                  </code>
                </p>
              )}
              <a
                href={`mailto:${BRAND.supportEmail}?subject=${encodeURIComponent([BRAND.name, digest].filter(Boolean).join(" · "))}`}
                style={{
                  color: PRIMARY,
                  textDecoration: "underline",
                  // Below the letters: Arabic ones hang under the line.
                  textUnderlinePosition: "under",
                  outlineColor: PRIMARY,
                  outlineOffset: 2,
                }}
              >
                {digest ? "أرسل هذا الرمز إلى الدعم" : "تواصل مع الدعم"} ·{" "}
                <span lang="en">
                  {digest ? "Send this code to support" : "Contact support"}
                </span>
              </a>
            </div>
          </div>
        </main>
      </body>
    </html>
  );
}
