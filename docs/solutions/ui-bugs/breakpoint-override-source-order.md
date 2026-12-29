---
title: Breakpoint overrides must come after the base rules they override
date: 2026-12-24
category: ui-bugs
module: frontend
problem_type: ui_bug
component: frontend
symptoms:
  - "A phone-only rule for the How it works step badge had no visual effect even though its media query matched"
  - "At 390px the badge kept its desktop 2.45rem size instead of the smaller size the breakpoint block declared"
root_cause: cascade_source_order
resolution_type: code_fix
severity: medium
tags:
  - css-cascade
  - media-query
  - source-order
  - specificity
  - accordion
---

# Breakpoint overrides must come after the base rules they override

## Solution

Keep base rules together, then responsive overrides in one block after them.

```css
/* Before - the override comes first, the base rule later wins */
@media (max-width: 60rem) {
  #how li::before {
    width: 2.2rem;
    height: 2.2rem;
  }
}
#how li::before {
  width: 2.45rem;
  height: 2.45rem;
}

/* After - base first, override last */
#how li::before {
  width: 2.45rem;
  height: 2.45rem;
}
@media (max-width: 60rem) {
  #how li::before {
    width: 2.2rem;
    height: 2.2rem;
  }
}
```

The same pass also made each accordion row a full tap target and aligned the badge and chevron with the title's first line, but those are separate fixes; the cascade one is the lesson here.

## Prevention

- Keep all breakpoint overrides for a component in one block placed after that component's base rules; do not interleave them.
- When a media-query rule "does nothing", check source order before reaching for `!important` or extra specificity. Adding specificity hides the ordering problem instead of fixing it.
- Verify responsive styling by reading computed styles at the actual breakpoint (Playwright `getComputedStyle` or DevTools) rather than trusting a screenshot or the source.
