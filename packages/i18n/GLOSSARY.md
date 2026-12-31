# Baynun UI Glossary — EN ⇄ AR (ISSUE-107 P3-5)

Purpose: EN ⇄ AR UI terms and the i18n:check guard. Last reviewed: 2026-12-31.

The main word list is [BRAND.md §6](../../docs/BRAND.md#6-glossary); if the two disagree, BRAND.md wins. This page adds the grammar notes below.

> Ported from the legacy app (`archive/legacy-v1`, issue #78). File paths, Prisma models and issue numbers below refer to that codebase; map them to the current packages before acting on them. Here the dicts are the JSON namespaces in `src/translations/{ar,en}/` (migrated by `scripts/migrate-legacy-dicts.ts`, issue #52) and the drift guard is `pnpm i18n:check`.

One glossary for every user-facing noun, enforced across ALL 19 dict modules
(`src/lib/i18n/dicts/*`). The rule: **one concept → one term family per
language.** Grammatical forms of the canonical term (possessives, bare,
with/without article) are fine; synonyms are not.

The drift guard: `pnpm i18n:check` (`tooling/scripts/src/i18n-check.mjs`, run
by `pnpm lint`) fails on the confusable variants below and on dialect, in the
translations, in every code file under `apps/` and `packages/` that holds
Arabic, except tests, and in unpublished blog posts. In the demo seed the
customer's lines may stay in dialect. It also fails when
[OPERATIONS.md](../../docs/OPERATIONS.md) no longer names an admin label as the
admin shows it. In the English translations it fails on the banned
English words. When a banned word names a different concept in one string (e.g.
a lead's employer), add that key to `ALLOWED` in the script with a one-line
reason. For a code file (e.g. patterns that match customers' words), use
`ALLOWED_CODE`.

## Canonical nouns

| EN (canonical)                | AR (canonical)     | Family & rules                                                                                    |
| ----------------------------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| workspace                     | مساحة العمل        | مساحتك / مساحة عملك possessives OK. **Never** منطقة العمل · المنظمة · المؤسسة · المنشأة (banned). |
| business (the activity)       | النشاط التجاري     | نشاطك التجاري · اسم النشاط. **Never** شركة / مؤسسة for the customer's business.                   |
| business name (signup field)  | اسم النشاط التجاري | Keeps the A18 bridge: «سيظهر كمساحة عملك» — signup speaks business, console speaks workspace.     |
| brand                         | العلامة التجارية   | علامتك التجارية possessive OK.                                                                    |
| branding (widget attribution) | العلامة            | Bare form allowed **only** in widget white-label toggles (إخفاء العلامة).                         |
| identity (workspace section)  | الهوية             | Org display identity — a distinct concept from brand.                                             |
| agent                         | وكيل               | وكيلك · الوكيل. **Never** بوت in the product; SEO titles and H2 may use it (BRAND.md §6).         |
| team                          | فريق               |                                                                                                   |
| teammate                      | زميل               | زميلك · الزملاء                                                                                   |
| member                        | عضو                |                                                                                                   |
| customer                      | عميل               | عميلك · عملاء · العملاء                                                                           |
| lead                          | عميل محتمل         |                                                                                                   |
| conversation                  | محادثة             | **Never** دردشة (banned).                                                                         |
| playground                    | ساحة التجربة       |                                                                                                   |
| widget                        | الويدجت            | ويدجت in flowing text without the article. **Never** نافذة المحادثة · أداة المحادثة · ودجت.       |
| channel                       | قناة               | قنوات                                                                                             |
| knowledge source              | مصدر معرفة         | المصادر · مصادر المعرفة                                                                           |
| business hours                | ساعات العمل        | دوام acceptable in flowing copy (مواعيد دوامك).                                                   |
| plan                          | الخطة              | **Never** باقة. A pack of ready answers is مجموعة إجابات.                                         |
| quota                         | الحد               | **Never** حصة.                                                                                    |
| ask for a person              | طلب موظف           | طُلب موظف once done. **Never** تحويل · تسليم · تصعيد for a conversation.                          |
| organization                  | — (internal)       | User-facing copy says workspace. "Organization" stays in API/dev docs only.                       |

## Rules

1. A new EN term ships with its AR canonical here in the SAME change — both
   dicts updated together (parity check enforces the key count).
2. Example business names may use متجر (store) — e.g. «متجر الرياض للعطور»,
   «وكيل المتجر». These are sample data, not terminology.
3. Flowing Arabic may inflect the canonical term; it may not replace it with
   a synonym (e.g. عملك/أعمالك fine as "your work/operations" in adjectival
   copy, NOT as the glossary noun "your business").
4. Marketing may not coin terms: landing copy uses the same glossary as the
   console (honesty law — ISSUE-107 A3/A12 precedents).

## Survey evidence (2026-11-26, 1920 keys)

- workspace: 39/39 uses are the مساحة family; 0 confusables.
- business: every noun use is the النشاط family (اسم النشاط، النشاط التجاري،
  نشاطك التجاري); 0 شركة/مؤسسة.
- brand/branding: علامة family throughout; sole bare use is the registered
  white-label toggle exception.
- agent: 156 uses of وكيل; 0 بوت. conversation: 0 دردشة.

State at P3-5 close: **unified** — this file + the ban-list make it law.
