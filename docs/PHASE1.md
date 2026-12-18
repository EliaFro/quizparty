# Phase 1 – multiplayer reliability

## Scope and architecture
- Existing vanilla HTML/CSS/JavaScript, browser localStorage for quiz data.
- Host browser owns room state, questions, deadlines, scores and answer reveal.
- PeerJS 1.5.4 and its public signaling service establish direct connections.
- No new runtime dependencies, credentials, database or billable service.
- Preserve the original license, quiz JSON schema and localStorage key.
- The room protocol is versioned and namespaced by deployment host. Use the same
  URL on host and all players; a prior version of the site cannot join new rooms.

## Improvements
- Fifteen-second timeouts for initial host opening and player handshake.
- Clear error, retry, cancel and connection feedback. A busy Join button cannot
  start another connection; callbacks from old peers are ignored.
- Cryptographic randomness for six-digit PINs, collision retry; no guarantee of
  private/authenticated room access from PIN alone.
- Per-connection handshake; validate message shape, strict numeric choice,
  question index and round. The host rejects duplicate joins/answers, malformed
  or late messages. Host monotonic timing prevents delayed timer ticks from
  admitting late answers. Players receive text options, not answer flags.
- Host acknowledges accepted answers; failed sends or missing acknowledgement
  can return the player to a reconnect screen.
- Reconnect uses a random, private 192-bit token kept in the player's tab memory.
  Recover the same name, score, submitted answer or current result in the
  still-running room, not by guessing a nickname. Replaced connections are
  ignored. Offline participants retain earned points; only connected eligible
  players count toward early question completion. A disconnect can therefore
  advance a question when the remaining eligible players have answered.
- Late joiners wait until the following question; replay resets scores and
  advances the round ID so old answers cannot affect a new round.
- Keyboard-operable lobby chips; accessible input names, zoom enabled, focus
  styles, reduced-motion support and text wrapping adjustments. No rebrand.
- Invalid import rows now fail cleanly; existing boolean-correct JSON files,
  including Maltese text, remain supported.

## Verification status
- Node's built-in test runner: 13 tests passing (deterministic fake peers,
  DOM, monotonic clocks and timers). Covers host timeout, collisions, signaling
  reconnect, duplicate joins, malformed messages, deadlines, scoring, resume
  token handling, late joins, replay, join failure and import Unicode.
- Syntax checks: all JavaScript files passed.
- Optional browser smoke test is included. In the development environment
  the Chromium launcher was present but its browser binary was missing;
  actual browser UI execution is **not verified** here.
- The user confirmed the original production version on a Mac and iPhone.
  That does not validate the modified branch. A preview device test is required.

## Manual acceptance checks before merging
1. Open a preview URL on the laptop, iPhone Safari and Android Chrome (if
   available). Join with the same PIN and scan QR; confirm name and count.
2. Run an entire quiz: correct/wrong/unanswered, timer expiry, scoreboard,
   podium, replay. Test long bilingual options at 320px and on a TV.
3. Try an invalid PIN, disconnect Wi-Fi briefly and retry. Disconnect a player,
   reconnect in their existing tab and verify score/answer retention. Try
   joining with duplicate nicknames; verify no overwrite.
4. Validate host cancellation, navigation back to the library, two separate
   rooms and loading a large existing JSON quiz. Zoom on mobile; check focus,
   announcements and reduced motion.
5. Check on a separate network (e.g. mobile data). Record which device/network
   combinations work and fail.

## Explicit limitations and follow-up
- Direct peer-to-peer gameplay still depends on public signaling, NAT/firewall
  traversal and the host tab. No guaranteed connection across networks.
- Host reload, tab close, device sleep or crash can terminate a game; page
  reload on a player loses its in-memory resume token. There is no durable
  server state, cross-device session recovery, authentication or anti-cheat
  protection against an untrusted host. A six-digit PIN is not a security
  boundary. The original static CDN dependencies remain.
- No artificial per-quiz question cap or subscription gate is introduced,
  but device/network capacity and localStorage quotas are real constraints.
- UI smoke test is deterministic only even when run; it is not a substitute
  for real PeerJS testing on each release.
- Future phases: original visual design; PDF/CSV/Excel/JSON import and review;
  curated quiz library; evaluate a server-backed transport and persistent
  storage (including authorization, rate limits and data retention); optional
  AI generation. No cloud billing or production changes in Phase 1.
