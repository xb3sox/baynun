# ADR-022: Adopt the 2026-12-18 Design System

## Status

Colour, type and shape superseded by [ADR-024](./ADR-024-design-system-2026-12-30.md) (2026-12-30). Accepted (2026-12-18). Supersedes the brand B colour and type decisions of 2026-12-01 (#60). The logo is not covered here (#874); the saffron landing stage is unchanged (#875).

## Context

The owner found the shipped brand B redesign poor (2026-12-16) and approved a new look on 2026-12-18 (#271, #873): ink, one indigo and an off-white paper, flatter and sharper.

## Decision

- **Colour:** the `baynun` palette in `colors/baynun.ts` becomes ink `#141416`, paper `#F7F5F0`, indigo `#2B2788` (dark: `#A3A2FF` on `#0D006A`), with warm neutrals and muted status colours. Full values and contrast ratios are in `docs/DESIGN.md`.
- **Type:** Commissioner (Latin text), Albert Sans (Latin display, weights 500 and 600), Source Code Pro (mono, 500), IBM Plex Sans Arabic unchanged. This replaces Inter, Alexandria and IBM Plex Mono. Arabic headings draw in Plex.
- **Shape:** base radius 6 px (was 8 px). Popovers and the widget get a hairline ring, no drop shadow.
- **Frozen ids:** the theme id `baynun`, the export name and the file name stay (ADR-019); only values change.

## Consequences

- Emails read the theme tokens and follow. Done in #875: the OG image code and script, the widget stylesheet, the default widget colour (`#2B2788`) and the saffron stage (now the warning-tint family; the manifest already reads `BRAND_COLORS`). Still open: the logo (#874).
- `border` hairlines are below 3:1 against the page, as in the approved design (decorative only). `input`, the edge of every control, meets 3:1 on every surface in both themes (#946). Focus uses the solid `--ring`.
