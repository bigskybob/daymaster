import { describe, it, expect } from "vitest";
import { applyWeekBoards, weekBoardsActive, buildWeekdayBoard, buildWeekendBoard, WEEKDAY_KEY, WEEKEND_KEY } from "../src/lib/weekboards.js";
import { layoutArchived, layoutAuto, hasAutoLayouts, autoLayoutForDay, setAutoAll, layoutForDay } from "../src/lib/daytypes.js";
import { emptyStore, migrateLayout } from "../src/lib/store.js";
import { mergeStores } from "../src/lib/sync.js";
import { TILES } from "../src/tiles/registry.js";

const seeded = () => migrateLayout(emptyStore());
const idsOf = layout => layout.columns.flatMap(c => c.tiles.map(t => t.id));

describe("per-layout calendar opt-in (#119)", () => {
  it("only lets the calendar pick a layout that is opted in, switched on, and declares days", () => {
    expect(layoutAuto({ days: [1], auto: true })).toBe(true);
    expect(layoutAuto({ days: [1] })).toBe(false);                          // not opted in
    expect(layoutAuto({ days: [1], auto: true, archived: true })).toBe(false); // switched off
    expect(layoutAuto({ auto: true })).toBe(false);                         // owns no day
  });

  it("autoLayoutForDay skips layouts that merely declare days", () => {
    const layouts = { seeded: { days: [3] }, mine: { days: [3], auto: true } };
    expect(layoutForDay(layouts, 3)).toBe("seeded");       // who DECLARES Wednesday
    expect(autoLayoutForDay(layouts, 3)).toBe("mine");     // who the calendar may show
    expect(autoLayoutForDay({ seeded: { days: [3] } }, 3)).toBe(null);
  });

  it("the seeded #105 boards declare days but are not opted in — nothing switches by itself", () => {
    const s = seeded();
    expect(hasAutoLayouts(s.layouts)).toBe(false);
    for (let d = 0; d < 7; d++) expect(autoLayoutForDay(s.layouts, d)).toBe(null);
  });

  it("setAutoAll opts every switched-on day-typed layout in or out, and no others", () => {
    const layouts = { a: { days: [1] }, b: { days: [2], archived: true }, c: {} };
    const on = setAutoAll(layouts, true);
    expect(on.a.auto).toBe(true);
    expect(on.b.auto).toBeUndefined();
    expect(on.c).toBe(layouts.c);
    expect(setAutoAll(on, false).a.auto).toBe(false);
    expect(layouts.a.auto).toBeUndefined();               // input untouched
  });

  it("folds a surviving legacy store.dayTypes into the layouts and drops the top-level key", () => {
    const s = seeded();
    s.dayTypes = true;
    const m = migrateLayout(s);
    expect("dayTypes" in m).toBe(false);
    expect(m.layouts.together.auto).toBe(true);
    expect(m.layouts.weekend.auto).toBe(true);
    expect(m.layouts.default.auto).toBeUndefined();        // declares no days
    expect(autoLayoutForDay(m.layouts, 6)).toBe("weekend");
  });

  it("a legacy flag that was off opts nothing in", () => {
    const s = seeded();
    s.dayTypes = false;
    const m = migrateLayout(s);
    expect("dayTypes" in m).toBe(false);
    expect(hasAutoLayouts(m.layouts)).toBe(false);
  });

  it("the opt-in SURVIVES a sync merge — the bug was that the old flag never did", () => {
    const local = { ...setAutoStore(seeded()), __savedAt: 2000 };
    const remote = { ...seeded(), __savedAt: 1000 };
    const merged = mergeStores(local, remote);
    expect(hasAutoLayouts(merged.layouts)).toBe(true);
    expect(autoLayoutForDay(merged.layouts, 6)).toBe("weekend");

    // And the old shape, for the record: a top-level flag is gone after one merge.
    const legacy = mergeStores({ ...seeded(), dayTypes: true, __savedAt: 2000 }, remote);
    expect(legacy.dayTypes).toBeUndefined();
  });
});

function setAutoStore(store) {
  return { ...store, layouts: setAutoAll(store.layouts, true) };
}

describe("week boards", () => {
  it("builds two boards that between them own every weekday exactly once", () => {
    const wd = buildWeekdayBoard(), we = buildWeekendBoard();
    expect(wd.days).toEqual([1, 2, 3, 4, 5]);
    expect(we.days).toEqual([0, 6]);
    expect([...wd.days, ...we.days].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("uses only registered tile types, and shares ids so a day's data carries across both", () => {
    const wd = buildWeekdayBoard(), we = buildWeekendBoard();
    for (const t of [...wd.columns, ...we.columns].flatMap(c => c.tiles)) {
      expect(TILES[t.type], `tile type ${t.type}`).toBeTruthy();
    }
    expect(idsOf(wd)).toEqual(["priorities", "build", "week", "practices"]);
    expect(idsOf(we)).toEqual(["priorities", "home", "week", "practices"]);
    // "priorities" is the id the default board has always used — same history.
    expect(idsOf(seeded().layouts.default)).toContain("priorities");
  });

  it("carries no content of its own — titles only, nothing personal in the source", () => {
    for (const t of [...buildWeekdayBoard().columns, ...buildWeekendBoard().columns].flatMap(c => c.tiles)) {
      expect(t.config.items).toBeUndefined();
      expect(t.config.links).toBeUndefined();
    }
  });

  it("applying them switches every other board off and lets the calendar pick", () => {
    const before = seeded();
    const after = applyWeekBoards(before);
    expect(weekBoardsActive(after.layouts)).toBe(true);
    expect(after.activeLayout).toBe(WEEKDAY_KEY);
    for (const key of Object.keys(before.layouts)) expect(layoutArchived(after.layouts[key])).toBe(true);
    expect(autoLayoutForDay(after.layouts, 2)).toBe(WEEKDAY_KEY);   // Tue
    expect(autoLayoutForDay(after.layouts, 6)).toBe(WEEKEND_KEY);   // Sat
    expect(autoLayoutForDay(after.layouts, 0)).toBe(WEEKEND_KEY);   // Sun
  });

  it("keeps every old board whole — tiles, links, tabs and all — just switched off", () => {
    const before = seeded();
    before.layouts.default.links = [{ a: 1 }];
    const after = applyWeekBoards(before);
    const { archived, ...rest } = after.layouts.default;
    expect(archived).toBe(true);
    expect(rest).toEqual(before.layouts.default);
  });

  it("is pure, and never touches the days", () => {
    const before = seeded();
    before.days = { "2026-3-2": { priorities: { priorities: [{ text: "x", done: true }] } } };
    const snapshot = JSON.stringify(before);
    const after = applyWeekBoards(before);
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(after.days).toBe(before.days);
  });

  it("run again, it keeps a week board you rearranged and re-asserts the flags", () => {
    const once = applyWeekBoards(seeded());
    once.layouts[WEEKDAY_KEY].columns[0].tiles.push({ id: "mine", type: "notes", config: { title: "Mine" } });
    once.layouts[WEEKDAY_KEY].archived = true;       // switched off by hand
    once.layouts[WEEKEND_KEY].auto = false;
    const twice = applyWeekBoards(once);
    expect(idsOf(twice.layouts[WEEKDAY_KEY])).toContain("mine");
    expect(weekBoardsActive(twice.layouts)).toBe(true);
    expect(Object.keys(twice.layouts)).toHaveLength(Object.keys(once.layouts).length);
  });

  it("survives a migration pass and a sync merge unchanged", () => {
    const applied = { ...applyWeekBoards(seeded()), __savedAt: 2000 };
    const migrated = migrateLayout(JSON.parse(JSON.stringify(applied)));
    expect(migrated.layouts[WEEKDAY_KEY]).toEqual(applied.layouts[WEEKDAY_KEY]);
    const merged = mergeStores(migrated, { ...seeded(), __savedAt: 1000 });
    expect(weekBoardsActive(merged.layouts)).toBe(true);
    expect(layoutArchived(merged.layouts.default)).toBe(true);
  });
});


describe("Mise-en-place on the week boards", () => {
  const center = l => l.columns.find(c => c.id === "col-center").tiles;
  const oldBoard = (name, days) => ({ name, days, auto: true, columns: [
    { id: "col-left", width: 27, tiles: [{ id: "priorities", type: "priorities", config: {} }] },
    { id: "col-center", width: 43, tiles: [{ id: "week", type: "week", config: {} }] },
  ] });
  const mine = { id: "morning", type: "checklist", config: { title: "Mise-en-place", items: ["Water", "Desk"], rules: { "1": { type: "x" } } } };
  const storeWith = () => ({ version: 6, activeLayout: "wk-weekday", days: { "2026-3-3": { morning: { checks: [true] } } }, layouts: {
    "wk-weekday": oldBoard("Weekday", [1, 2, 3, 4, 5]),
    "wk-weekend": oldBoard("Weekend", [0, 6]),
    solo: { name: "Solo", archived: true, columns: [{ id: "col-center", tiles: [mine] }] },
  } });

  it("applying the week boards leads both with the user's Mise-en-place, set to shelve when done", () => {
    const s = applyWeekBoards({ version: 6, activeLayout: "solo", days: {}, layouts: { solo: { name: "Solo", columns: [{ id: "col-center", tiles: [mine] }] } } });
    for (const key of [WEEKDAY_KEY, WEEKEND_KEY]) {
      const t = center(s.layouts[key])[0];
      expect(t.id).toBe("morning");
      expect(t.config.items).toEqual(["Water", "Desk"]);
      expect(t.config.doneBehavior).toBe("shelf");
      expect(s.layouts[key].misePinned).toBe(true);
    }
  });

  it("puts the user's own Mise-en-place back on boards that lost it, with their items and rules", () => {
    const s = migrateLayout(storeWith());
    for (const key of [WEEKDAY_KEY, WEEKEND_KEY]) {
      const t = center(s.layouts[key])[0];
      expect(t.id).toBe("morning");
      expect(t.config.items).toEqual(["Water", "Desk"]);
      expect(t.config.rules).toEqual({ "1": { type: "x" } });
      expect(t.config.doneBehavior).toBe("shelf");
      expect(s.layouts[key].misePinned).toBe(true);
    }
    expect(s.days["2026-3-3"].morning).toEqual({ checks: [true] });   // history untouched
  });

  it("runs once: a board where the tile was later removed keeps it removed", () => {
    const s = migrateLayout(storeWith());
    const wd = s.layouts[WEEKDAY_KEY];
    wd.columns = wd.columns.map(c => ({ ...c, tiles: c.tiles.filter(t => t.id !== "morning") }));
    const again = migrateLayout(s);
    expect(idsOf(again.layouts[WEEKDAY_KEY])).not.toContain("morning");
  });

  it("never adds a second copy to a board that already has it", () => {
    const s = migrateLayout(migrateLayout(storeWith()));
    expect(idsOf(s.layouts[WEEKEND_KEY]).filter(id => id === "morning")).toHaveLength(1);
  });
});
