# Asala Hub landing page review

14 December 2026 · Local production build · English and Arabic · Signed out

This report records the original landing page review. For the later viewport animations, tree motion, responsive typography and browser measurements, see [the current frontend guide](docs/03-frontend.md#artwork-and-motion) and [landing page checks](docs/10-testing.md#landing-page-checks).

final result: passed

## Evidence

Paths below refer to the local review folder alongside the copy of this report. No production data or test accounts were used.

| View | Approved source | Browser capture | Comparison |
| --- | --- | --- | --- |
| Desktop | `Asala-Hub-Review/01-Desktop-Hero.png` (1448 × 1086) | `landing-qa/desktop.jpg` | `landing-qa/desktop-check.png` |
| Mobile | `Asala-Hub-Review/04-Mobile.png` (887 × 1774) | `landing-qa/mobile.jpg` | `landing-qa/mobile-check.png` |
| Supporting views | `Asala-Hub-Review/02-Desktop-Walkthrough-and-Features.png`, `03-Desktop-Mission-Goals-FAQ-and-Footer.png`, `05-Arabic-RTL.png`, `06-Logo-Reference.png` | Live in-app browser at 352, 390 and 1232 CSS px widths | Manual inspection of text, controls, asset placement and direction |

The two comparison sheets place the approved design on the left and the rendered build on the right. Lighthouse used 1448 × 1086 and 390 × 844 CSS pixels at device scale 1. Its final screenshot thumbnails measure 498 × 374 and 230 × 498. The desktop comparison uses a common 740 px width. The mobile comparison fits both views to 390 × 844, top aligned, preserving the different source aspect ratio. Use the sheets for composition and the live page for detail. Neither thumbnail is evidence of pixel-perfect rendering.

## Findings and follow-up checks

- The static hero preserves the two figures, river, sky, logo, two-line heading, CTA hierarchy and role selector. Live inspection checked both mobile control rows, the Arabic title and button order, menu, sign-in form, walkthrough, illustrations, mission, FAQ and footer. Arabic kept the artwork in place and reversed the interface. No horizontal overflow was observed in the narrow Arabic check.
- The active scene adds a pause control over the bottom corner, outside the text and sailboats. A blocked atlas initially left an unusable pause control (P2). The revised view waits for successful decoding. Repeating the failed request left the full static illustration and sign-in action with no pause control. Active playback and manual pause were also exercised.
- After deferring the Arabic font and supporting art, the final English comparisons retained the composition. Arabic loaded after switching languages. Scrolling to the walkthrough and FAQ loaded the required illustrations. No console errors or warnings appeared on the final preview.
- Minor differences (P3) include slightly tighter heading typography, line wraps and taller mobile touch targets. The offline walkthrough explicitly distinguishes drafts from queued work. The footer Contact link uses the author's GitHub profile.
- See `docs/10-testing.md` for the transfer budgets and slow-link limitation. Physical device testing and live authenticated network traces remain pilot checks.
