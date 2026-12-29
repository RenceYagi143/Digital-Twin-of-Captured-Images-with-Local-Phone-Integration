---
title: New section class names can collide with existing modifier classes
date: 2026-12-24
category: ui-bugs
module: frontend
problem_type: ui_bug
component: frontend
symptoms:
  - "Hero harvest reading chip left its absolute position, dropped to its own line, and sat about 10px off the left edge at 320px width"
  - "Crop Health Map gallery card rendered as a flat empty tile with no photograph"
  - "The new harvest and aerial sections inherited right and bottom offsets meant for a hero chip"
root_cause: cascade_source_order
resolution_type: code_fix
severity: medium
tags:
  - css-cascade
  - class-name-collision
  - specificity
  - source-order
  - naming
---

# New section class names can collide with existing modifier classes

## Problem

A temporary stylesheet built during one session for home intro sections defined bare `.harvest` and `.aerial` band rules. The file was never committed in that form and no longer exists in the tree; the measurements below are from that session's build, tests and screenshots, none of which were retained. `styles.css` already used both names as single-class modifiers — `.harvest` on the hero reading chips and `.aerial` on a gallery `.photo` — and because the temporary stylesheet was imported after `styles.css` in `main.ts` at the time, the band rules overrode those unrelated components.

## Symptoms

- Hero harvest reading chip left its absolute position, dropped to its own line, and sat about 10px off the left edge at 320px width
- Crop Health Map gallery card rendered as a flat empty tile with no photograph
- The new harvest and aerial sections inherited `right` and `bottom` offsets meant for a hero chip

## What Didn't Work

- Treating the hero geometry failure as a responsive spacing problem: the chip sitting off-edge at phone widths and reaching into the intro copy at desktop width looked like the new hero action row crowding the reading anchors. Adjusting gaps could not explain a chip leaving flow; computed styles showed `position: relative` and `overflow: hidden` coming from the new `.harvest` band rule.
- Relying on the Playwright suite to catch every collision: its hero geometry assertions caught the displaced chip, but nothing asserted gallery photo backgrounds, so the `.photo.aerial` wipe only appeared in a browser screenshot. One instance was loud, the other silent.

## Solution

Rename (or id-scope) the new section classes so they cannot match existing modifiers:

```css
/* Before — session stylesheet (deleted with the feature; not in the current tree),
   imported after styles.css in main.ts at the time */
.harvest {
  position: relative;
  overflow: hidden;
  background: var(--scene-deep);
}
.aerial {
  background: var(--bg);
}

/* After */
.harvest-band {
  position: relative;
  overflow: hidden;
  background: var(--scene-deep);
}
.aerial-story {
  background: var(--bg);
}
```

Per this session's conclusion, the rename was verified at the time by the hero geometry test passing on rerun and by screenshots at phone and desktop widths in both themes showing the chip back in place and all four gallery photographs rendering; no screenshots or test artifacts were retained in the tree. The renamed classes do not exist in the current tree either: the intro feature was later removed wholesale at the owner's request — that removal is present in the uncommitted working tree as of this writing, while HEAD still contains the feature. The modifier classes and import order below are unchanged in the working tree, so the collision mechanism is still live for the next stylesheet.

## Why This Works

- In `styles.css`, the reading and photo modifiers are bare single-class selectors: `.harvest` sets the chip's `right`/`bottom` offsets and leader-line variables, and `.aerial` sets a `background-position` on `.photo`. They match any element carrying that class, not only `.reading` or `.photo` elements.
- A single-class selector has the same specificity in both files, so source order decides. `main.ts` imports `styles.css`, then `workspace.css`, then `bento.css`, then page stylesheets — a later file redefining `.harvest` silently wins over the chip rule, and the section in turn inherits the chip's offsets.
- A same-named `.aerial` rule in a later stylesheet that sets the `background` shorthand resets `background-image` set by the `.photo` rule in `styles.css` — per this session's finding, that is what erased the gallery photograph rather than merely restyling it.

## Prevention

- Grep a candidate class name across `frontend/src/**/*.css` and `frontend/index.html` before using it for a new section or component. Treat the existing single-word modifiers in `styles.css` as reserved: `.water`, `.grade`, `.harvest`, `.bud`, `.aerial`, `.fruit`.
- Scope new bands to their id (`#harvest`) or give them prefixed class names (`.harvest-band`, `.aerial-story`). Avoid bare generic nouns that read like modifier names.
- After adding a stylesheet, verify computed `position` and `background-image` for same-named existing components at real viewports (Playwright `getComputedStyle` or a screenshot) — the same habit the breakpoint-ordering lesson in the related doc recommends, applied cross-file.
- Recommended check, not yet written: extend the Playwright suite with an assertion that every `.photo` tile computes a `crops.webp` `background-image` (and that `.reading` chips remain `position: absolute`). The gallery collision was silent because no test covered photo backgrounds; a duplicate-class lint would need new tooling this repo does not currently run.

## Related Issues

- [Breakpoint overrides must come after the base rules they override](breakpoint-override-source-order.md) — same cascade mechanism, different surface: intra-file breakpoint ordering versus cross-file class-name reuse.
