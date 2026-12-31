# TwoDrive design direction

Reading this as: a personal file handoff utility for the owner and share-link recipients, in a warm paper ledger and dispatch-slip style. Dial: ENERGY 1 / RHYTHM 2 / MOTION 1.

## Identity

TwoDrive is a small, practical handoff: choose a file, get a link, know when it leaves. The interface borrows from a paper dispatch ledger rather than a developer dashboard. It should feel calm, direct, and a little editorial.

The only brand mark is the product name in a serif face. No generated logo, avatar, illustration, or stock image is used. The repeated motif is a pair of rules: a full-width ink rule with one short accent rule under the wordmark, and clean rules separating file rows.

## Palette

Light is the base theme: warm paper `#F4EFE4`, soft paper surface `#FBF7EE`, deep green-black ink `#1C2621`, muted ink `#536158`, and one burnt-orange accent `#A23E19`. Dark uses warm charcoal `#161A17`, raised surface `#202620`, ivory ink `#F2ECDF`, muted ivory `#B8B4A4`, and a lighter apricot accent `#FF9A6C` with dark text.

Neutrals carry structure. The accent is reserved for the primary action of the current view, focus rings, the short brand rule, and progress fill. No gradients, glass blur, glow, or decorative shadows. A working light/dark toggle ships because there is no brand reason to force one mode.

## Typography

- Display and wordmark: a Palatino/Iowan/Georgia serif stack, chosen for the editorial ledger voice. No external font request.
- Interface text: Segoe UI/system sans stack, chosen for plain readability at small sizes.
- Filenames and short technical values: system monospace, chosen to separate literal identifiers from prose. No large monospace headings.

## Favicon

The tab icon in `public/favicon.svg` is a warm paper tile with a deep-ink serif numeral `2` over the two-rule motif: one full ink rule and one short burnt-orange rule. It reuses the existing palette and typography, stays legible at 16px as a bold monogram, and avoids a separate gradient, emoji, or stock icon style.

## Layout and spacing

The page is one wide column up to 1100px. The masthead holds the wordmark, tagline, and theme toggle. The main dashboard is an asymmetric two-column composition: a narrower upload intake on the left, a wider active-file ledger on the right. At 820px it becomes one column with the upload intake first. A shared link replaces the workspace with one focused dispatch panel, so the recipient sees the file before any management controls.

Sections are separated by rules and whitespace, not nested bordered cards. The drop area is the only dashed boundary because it is a drop target. File rows are list items separated by a single rule. Controls use 4px to 6px radii with a clear hierarchy: 4px for controls, 6px for the drop surface. Interactive targets are at least 44px tall.

## Motion and states

Motion is limited to hover, focus, active, and upload-progress transitions, around 120ms. There are no loops, bounces, floats, or entrance animations. `prefers-reduced-motion` removes transitions.

Every data view has named loading, empty, and error text. Upload feedback uses text plus progress, not color alone. The focused share view has explicit unavailable-link copy. Toasts use `aria-live` and link preservation is a real clipboard action.

## Accessibility

Body and label contrast is checked against WCAG AA at 4.5:1; control boundaries and focus rings at 3:1. All controls are native buttons or links with visible labels. Focus uses a 3px outline with offset. The drop zone has a keyboard-operable button alternative. Long filenames wrap with `overflow-wrap:anywhere` and flex/grid children use `min-width:0`.
