// The week boards — two small boards that put the weekly plan on the day, in
// place of the full default board and its presets:
//
//   Weekday (Mon–Fri):  Mise-en-place · This Week · Today's 3 · Today's build · Practices
//   Weekend (Sat/Sun):  Mise-en-place · This Week · Today's 3 · Home & family · Practices
//   (Mise-en-place is added when the boards are applied, from the user's own tile.)
//
// They are created by a deliberate action in ✎ Layout, never by a migration: a
// migration that seeded boards and let the calendar pick them would move every
// existing user off the board they built the next time they opened the app.
//
// What applying them does, and does not, change:
//   - adds the two boards if they are missing (an edited one is left as it is)
//   - lets the calendar pick between them by weekday (`auto`, see daytypes.js)
//   - switches every other board OFF (`archived`) — kept whole, one tap from back
//   - never touches `store.days`. Tile ids that already carry history are reused
//     ("priorities"), so the day's top three are the same record on every board.
//
// The boards hold structure only. What the week tile and the practices list show
// comes from the week page at runtime (lib/week.js), not from anything in here.

import { misePinnedColumns, findOwnMise } from "./store.js";

export const WEEKDAY_KEY = "wk-weekday";
export const WEEKEND_KEY = "wk-weekend";

const ACCENT = "#6a9a7a";

const tiles = {
  week:       () => ({ id: "week",       type: "week",       config: { title: "This Week", accent: ACCENT } }),
  priorities: () => ({ id: "priorities", type: "priorities", config: { title: "Today's 3", count: 3, compact: true } }),
  build:      () => ({ id: "build",      type: "planner",    config: { title: "Today's build", accent: "#7a6abf" } }),
  practices:  () => ({ id: "practices",  type: "practices",  config: { title: "Practices", accent: ACCENT } }),
  // persist: one running list across days, so something put here on Saturday is
  // still there on Sunday (and next weekend) until it is ticked off.
  home:       () => ({ id: "home",       type: "project",    config: { title: "Home & family", count: 4, persist: true, defaultOpen: true } }),
};

// col-center renders FIRST on a phone (see the mobile order in App.jsx), so the
// week tile sits there: it is the first thing on screen on either board.
const board = (name, days, left, right) => ({
  name, days, auto: true,
  quickAdd: false,   // no standing "+ Add Project" button under the left column
  columns: [
    { id: "col-left",   width: 27, tiles: left },
    { id: "col-center", width: 43, tiles: [tiles.week()] },
    { id: "col-right",  width: 30, tiles: right },
  ],
});

// Mise-en-place leads the centre column of a week board, copied from the user's
// own (their items and rules) when they have one. Done here, not in the builders,
// so the boards in this public file stay titles-only. misePinned tells the
// migration in store.js it has been placed.
function withMise(layout, store) {
  if (layout.misePinned) return layout;
  const has = layout.columns.some(c => (c.tiles || []).some(t => t.id === "morning"));
  return { ...layout, misePinned: true, columns: has ? layout.columns : misePinnedColumns(layout.columns, findOwnMise(store)) };
}

export const buildWeekdayBoard = () =>
  board("Weekday", [1, 2, 3, 4, 5], [tiles.priorities(), tiles.build()], [tiles.practices()]);

export const buildWeekendBoard = () =>
  board("Weekend", [0, 6], [tiles.priorities(), tiles.home()], [tiles.practices()]);

const isWeekKey = key => key === WEEKDAY_KEY || key === WEEKEND_KEY;

// Are both boards present, switched on, and being picked by the calendar?
export function weekBoardsActive(layouts = {}) {
  return [WEEKDAY_KEY, WEEKEND_KEY].every(k => {
    const l = layouts?.[k];
    return !!l && l.auto === true && l.archived !== true;
  });
}

// Pure: returns a new store with the week boards in place and every other board
// switched off. Safe to run again — it re-asserts the flags and adds only what is
// missing, so a week board you have rearranged keeps your arrangement.
export function applyWeekBoards(store) {
  const existing = store?.layouts || {};
  const live = (key, fresh) => {
    const cur = existing[key];
    if (!cur) return fresh;
    const { archived, ...rest } = cur;
    return { ...rest, auto: true, days: Array.isArray(cur.days) && cur.days.length ? cur.days : fresh.days };
  };
  const layouts = {
    [WEEKDAY_KEY]: withMise(live(WEEKDAY_KEY, buildWeekdayBoard()), store),
    [WEEKEND_KEY]: withMise(live(WEEKEND_KEY, buildWeekendBoard()), store),
  };
  for (const [key, layout] of Object.entries(existing)) {
    if (!isWeekKey(key)) layouts[key] = { ...layout, archived: true };
  }
  return { ...store, layouts, activeLayout: WEEKDAY_KEY };
}
