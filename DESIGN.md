# PineTwin interface

The homepage introduces a field through an illustrated model and three example readings. Each reading opens the corresponding tool for the active field. The Market & ROI page also shows regional retail prices and agriculture news without a saved field. The price card separates the DA report date and region from the field’s editable farm-gate projections.

The wide layout uses a shared toolbar with an active page indicator and a field selector in the workspace. Narrow layouts move navigation into a menu and put maps and the viewer before the detail panels. Touch shortcuts lead to layers, exports and projections. Keyboard users can skip to content, dismiss menus with Escape and navigate the health map.

## Design choices

The design uses locally bundled Inter Variable and Lucide icons, with a custom pineapple mark. The palette and illustration are PineTwin choices. The interface uses a near-black theme, with pineapple-leaf green marking navigation and interactive elements and pineapple gold marking primary actions and market figures. Green and yellow stay as the two accents, with neutral surfaces. The design applies the principles of Apple’s Human Interface Guidelines on the web, including larger text and touch targets (Accessibility, Vision and Mobility), translucent overlays confined to controls (Materials, Liquid Glass), system color scheme (Dark Mode, Best practices), and reduced motion (Motion, Best practices).

The table gives computed sRGB contrast ratios for the CSS foreground variables on each solid background. The columns correspond to `--ink`, `--muted`, `--accent`, `--danger` and `--warning`.

| Background | Text | Secondary | Accent | Error | Warning |
| --- | ---: | ---: | ---: | ---: | ---: |
| Light surface | 17.43 | 6.42 | 6.52 | 6.48 | 6.32 |
| Light hero | 16.68 | 6.14 | 6.24 | 6.20 | 6.05 |
| Light background | 16.25 | 5.99 | 6.08 | 6.04 | 5.90 |
| Light tint | 15.26 | 5.62 | 5.70 | 5.67 | 5.53 |
| Dark surface | 16.13 | 7.57 | 9.52 | 8.86 | 12.03 |
| Dark hero | 16.96 | 7.96 | 10.01 | 9.32 | 12.65 |
| Dark background | 17.65 | 8.28 | 10.42 | 9.69 | 13.16 |
| Dark tint | 14.18 | 6.66 | 8.37 | 7.79 | 10.58 |

The price desk on Market & ROI sets its plot in a frosted-glass instrument pane inside the card, with a smoked frosted finish, with a hairline edge and an inner highlight. The pane carries a right-hand price scale, one green or red rounded candle per report (a candle opens at the previous print and closes at the current one), a dashed last-price line with a pinned capsule tag, and a quiet OHLC header. In the comparison view the legend filters the candle field to one market at a time, so the series never cross. A compact version of the same candle strip, with the latest price and change, sits on the Dashboard in the same material. On phones a bottom tab bar keeps Home, Dashboard, Real-Time Twin, Crop Health Map and Market & ROI one thumb-tap away; AI Phenology and Fields live in its More sheet.

## Workspace layout

Dashboard, Real-Time Twin, AI Phenology, Crop Health Map, Market & ROI and Fields share one bento layer, `frontend/src/bento.css`: frosted-glass cards with a hairline edge and inner highlight over a quiet ambient field, a 12-column bento bed with span utilities, and fallbacks for reduced transparency and higher contrast. Each page keeps its own scoped stylesheet in `frontend/src/pages/`, loaded after the shared layer, so a page owns its arrangement without overriding another's. The arrangement follows Apple's bento and HIG craft: one dominant tile per band (the twin viewer, the health map, the price chart, the crop-health ring), unequal companion tiles, tight related groups and no decorative filler. Every card, control and text string is preserved from the previous layout; only placement, grouping and material changed.

## Illustrations

Created with the built-in Imagegen tool and encoded as local WebP files: [example field](frontend/public/plantation.webp) and [four feature photographs](frontend/public/crops.webp). These images are illustrative and do not represent observations of either saved plantation.

