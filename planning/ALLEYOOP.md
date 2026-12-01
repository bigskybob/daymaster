# Daymaster — session handoff

*The next session starts here. Newest first; keep the current session plus one
back, and let /historian carry the rest into the Chronicle.*

---

## 2026-12-01 — week boards: the weekly plan on the day. START HERE

**Committed and pushed to `main` (the app deploys from CI). The Worker is NOT deployed**, so
`/week` isn't live yet. Suite **245 → 318** green, build clean, Worker bundles
(`wrangler deploy --dry-run`). Checked in headless Chrome at 1400 and 390.

### What Rob asked for, and his four calls

The weekly planning session's decisions weren't reaching the day, and Daymaster had become too
complex to open. A consult settled it: the day lives in Daymaster · **two boards** (weekday +
weekend) · the board shows outcomes + direction, today's line, focus + the no-list · ticks are
**tallied into a copy block** for the weekly review (no writes to Notion).

### What was built

| Piece | Where |
|---|---|
| Week-page parser (headings → compact week object), shared by Worker and app | `src/lib/weekparse.js` |
| `GET /week` — reads the hub's "Week of …" subpage, returns only the parsed plan | `worker/src/index.js` |
| Week state (Worker fetch · paste · localStorage cache), weekly tally, copy block | `src/lib/week.js` |
| `week` tile (This Week) and `practices` tile (tick-list from the scorecard) | `src/tiles/week.jsx` |
| The two boards + the action that applies them | `src/lib/weekboards.js`, **❖ Week boards** in ✎ Layout |
| **#117** — every layout mutation targets the rendered board | `layoutKeyRef` in `src/App.jsx` |
| **#119** — calendar opt-in moved onto each layout (`auto`); boards can be off (`archived`) | `src/lib/daytypes.js`, migration in `store.js` |
| Header: theme / font / background / reminders / account / backup fold behind **⋯** | `src/App.jsx` |

### Decisions worth re-reading before touching this code

1. **This repo is public, so no week content lives in it** — not in source, not in fixtures.
   The boards hold structure and generic titles; everything shown comes from the week page at
   runtime. Test fixtures use a made-up week. Keep it that way.
2. **The boards are applied by a button, never by a migration** — the same reason #105's
   auto-switch is opt-in. Applying them switches every other board off, kept whole.
3. **#119 was fixed differently from the ticket.** Not `layouts.default.__dayTypes`: the flag is
   per layout (`auto: true`), and `archived: true` means off. `store.dayTypes` is gone;
   `migrateLayout` folds a surviving one into the layouts. This is the review's Page `live`
   flag in miniature — `autoLayoutForDay` is "first live page whose days match".
4. **Practice ticks are keyed by the practice's NAME**, not by row index: the list comes from
   that week's scorecard and may change next week, and an index would silently re-label the
   days already logged.
5. **The week is cached in localStorage, not in the store** — `mergeStores` is a whitelist
   (see the standing cautions below), and a cache of a page that lives elsewhere has no
   business syncing.
6. The parser sections on HEADINGS (Direction · outcomes · scorecard · project focus · saying
   no · week map). A renamed heading drops that section; `reason: "empty_page"` says so.

### Waiting on Rob

1. **Worker:** share the planning hub with the Notion integration (a probe on 12-01 got Notion's
   404, i.e. not shared), then `wrangler deploy`. Until then the week tile's **Paste** box is
   the way in — it runs the same parser.
2. **In the app:** ✎ Layout → ❖ Week boards. **Close Daymaster on other devices first and
   reopen them after** — the layout clobber (#120) is still open, and a device holding the old
   layouts in memory can overwrite the new ones on its next save. Running ❖ Week boards again
   repairs it.

### Backlog, as it now stands (nothing written to Notion this session)

#117 and #119 are cooked here, awaiting taste. #116, #100, #118 and #120 are untouched and
still worth doing. Phase 3 (#121–#128) should be **re-read, not cooked**: two small boards with
no tabs make most of the sixteen mechanisms moot by disuse, which may be all the model change
this app needs. Next free id is still #132.

### Standing cautions (carried forward)

- Day keys are **unpadded** `Y-M-D` — never string-compare them, use `dayKeyVal()`.
- Per-day data is keyed by **tile id and shared across layouts**; never mint, re-key or
  namespace an id. The week boards reuse `priorities` for exactly this reason.
- **Never add a top-level store key** — `mergeStores` keeps only the ones it names.
- `docs/` is the **build output** and is gitignored; CI deploys on push to `main`.
- #112 (capture → ClipJob) is still code-complete and NOT LIVE: four config steps on its ticket.

---

## 2026-08-24 (evening) — view-layer design review

**Design only. No code changed this session.** The next cook starts with Phase 0/1 below.

- **Design doc:** https://claude.ai/code/artifact/9424ea7b-c571-4ef9-af2d-7c2a1b9fdf62
- **Full technical record:** `planning/view-layer-review-2026-08-24.md` — read the migration plan
  and the appendix brief before touching Phase 3.
- **Tickets:** #116–#131 filed in Notion.

### What happened

Rob called the interface unusable — "3 or 4 ways trying to do the same thing." A 34-agent
adversarial review (5 code readers → 4 opposed proposals → review → counter-review → 12
adversarial verdicts → 3 judges → synthesis) found **sixteen** mechanisms deciding what's on the
board, across **fifteen** configuration surfaces. The answer is **Page / When / Tidy**: 16 → 3.

### ⚠ TWO LIVE BUGS, both from this morning's #105, both proven not inferred

1. **#119** — `store.dayTypes` is a TOP-LEVEL key. `mergeStores` returns exactly
   `{version, activeLayout, layouts, days, __savedAt}`, so **every Drive sync destroys it**
   (proven by execution). Day-types silently switch themselves back off.
2. **#117** — the board renders `resolveLayoutKey` (manual > calendar > stored) but
   `mutateLayout` (App.jsx:345) and `deleteLayout` (App.jsx:470) still write `s.activeLayout`.
   When the calendar auto-selects, **every edit — and every content write, including project
   items and the Ideas log — lands on the board you are not looking at**, and 🗑 deletes a board
   you cannot see.

Fix them together: #119 alone un-masks #117.

### The lane, in order

| Phase | Tickets | Note |
|---|---|---|
| **0 · Trust** | #116, #100 | Ships first. #116 alone, then #100. Hard gate — do not migrate over a live auth bug. |
| **1 · Fix today's board** | #117, #118, #119 | **THE SAFE STALL POINT.** No model change, no migration. If the lane dies here Rob is still strictly better off. |
| **2 · Sync gate** | #120 | Hard gate on #124. A library of small page objects makes the wholesale clobber bite more often. |
| **3 · The model** | #121, #122, #131, #123, #124, #125, #126, #127, #128 | Gated on Phase 1 tasted + build stamp confirmed on every device. |
| **4 · Held for evidence** | #129, #130 | Do not fire on a hunch. #129 needs ~6 weeks of use; #130 needs Rob to ask. |

### Standing cautions for this lane

- **NEVER touch `store.days`.** It is keyed by unpadded `Y-M-D` and by **tile id**, and the tile id
  is the only join between the view layer and history. Never mint, re-key or namespace an id.
- **Never add a top-level store key.** `mergeStores` is a whitelist — that is bug #119's whole
  cause, and it is why the normalized-tile-store proposal was rejected despite being the better
  data model. New state goes nested inside a layout, or in localStorage.
- **Escrow before the migration** (#122): snapshot raw local **and** raw Drive payload separately,
  **before** `mergeStores` runs. Snapshotting `applyStore`'s argument preserves already-clobbered
  state.
- `docs/` is the build output and is gitignored; CI deploys on push to `main`.

### Reconciled backlog

#31 closes via #124 · #115 folds into #118 · #108 **Blocked** (its premise dies with tabs —
re-scope, don't resume) · #93 re-held until #123 · #103 partly delivered by #126 · #100 widened
to a Phase 0 gate.

### Waiting on Rob

1. Should picking a page on the phone change the laptop? (Recommendation: no — device-local.)
2. Turn on the 11-tile `am-focus` morning board? Wed 8am goes 19 tiles → 11, zero authoring.
3. How many devices, and can they all be opened online this week? **Gates Phase 3.**

Also still unresolved from this morning: **#112 is code-complete but NOT LIVE** — it needs Rob's
four Slack/Worker config steps. And seven dishes await taste (#82, #87, #92, #97, #99, #102-P1,
plus #105/#113 — though the review says taste #105 only after #117+#119 land).

---
