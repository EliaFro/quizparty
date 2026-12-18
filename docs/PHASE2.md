# Phase 2 — QuizNight identity and responsive interface

## Scope

Build an independent visual identity on top of the Phase 1 multiplayer foundation.
The proposed charcoal, lime and pastel palette, typography, and lettered answer
cards are original design choices for QuizNight. The MIT attribution remains
intact. No proprietary game assets are used.

- Landing page separates joining and hosting. Local quiz storage is explained.
- Library shows saved quiz count and clearly grouped host/edit/export/delete actions.
- Editor uses a responsive question navigation and editing layout.
- Host lobby emphasizes PIN, QR, copyable join link, participant count and start.
- Host and player gameplay, reveal, leaderboard and final results use a consistent
  design, with letter labels supplementing color.
- Mobile styles, focus indicators, reduced-motion support and text contrast checks.
- No new runtime dependencies, accounts, API keys, database, or paid service.
  The original PeerJS signaling dependency, local storage and host-tab limitations
  remain. PDF imports and AI generation are not in this phase.

## Checks and release status

Run `node --test tests/*.test.cjs` and `git diff --check` from the repository root.
The mocked multiplayer regression tests cover connection lifecycle, scoring,
duplicate/stale messages, reconnects, late joins, JSON import and share-link
clipboard success/failure. Interface tests check identity, DOM references, key
controls, responsive style rules and core text contrast. They do not prove
visual layout or real network behavior. The optional Playwright smoke harness
requires an installed supported Chromium browser; that executable was
unavailable in the editing environment.

This phase is a separate draft branch, not yet deployed to production.

Before merging to production:
- Open an HTTPS preview and inspect desktop/TV and narrow phone layouts,
  including long bilingual answers and quizzes with many questions.
- Verify host creation, PIN/QR/link sharing, player joins from real devices,
  correct/incorrect answers, time expiry, leaderboard, replay and disconnect/rejoin.
- Verify creating, editing, importing/exporting and deleting a quiz.
- Check keyboard navigation and readable text at phone and TV sizes.
