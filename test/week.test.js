// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { weekDates, tallyWeek, weekCopyBlock, pasteWeek, resetWeekState, WEEK_KEY } from "../src/lib/week.js";

const PRACTICES = [
  { name: "Morning stretch", target: "7" },
  { name: "Pages read", target: "5" },
];

// Wed 2026-03-04, in the week Mon 03-02 … Sun 03-08. Day keys are unpadded.
const WED = new Date(2026, 2, 4, 10, 0);
const practicesOn = checks => ({ practices: { checks, _type: "practices" } });

describe("weekDates", () => {
  it("returns Monday through Sunday of the week containing the date", () => {
    const d = weekDates(WED);
    expect(d).toHaveLength(7);
    expect([d[0].getDay(), d[6].getDay()]).toEqual([1, 0]);
    expect([d[0].getDate(), d[6].getDate()]).toEqual([2, 8]);
  });

  it("treats Sunday as the LAST day of its week, not the first of the next", () => {
    const d = weekDates(new Date(2026, 2, 8));
    expect(d[0].getDate()).toBe(2);
    expect(d[6].getDate()).toBe(8);
  });
});

describe("tallyWeek", () => {
  const days = {
    "2026-3-2": practicesOn({ "Morning stretch": true, "Pages read": true }),
    "2026-3-3": practicesOn({ "Morning stretch": true, "Pages read": false }),
    // 2026-3-4 (today): the board was open but the practices tile untouched
    "2026-3-4": { priorities: { priorities: [{ text: "x", done: true }], _type: "priorities" } },
    // Last week must not leak in.
    "2026-2-27": practicesOn({ "Morning stretch": true }),
  };

  it("counts each practice's ticked days within this week only", () => {
    const t = tallyWeek(days, PRACTICES, WED);
    expect(t.rows).toEqual([
      { name: "Morning stretch", target: "7", count: 2, days: ["Mon", "Tue"] },
      { name: "Pages read", target: "5", count: 1, days: ["Mon"] },
    ]);
  });

  it("reports untouched days up to today as not recorded — and never the days still ahead", () => {
    expect(tallyWeek(days, PRACTICES, WED).notRecorded).toEqual(["Wed"]);
    expect(tallyWeek({}, PRACTICES, WED).notRecorded).toEqual(["Mon", "Tue", "Wed"]);
  });

  it("finds the ticks by type, whatever the tile's id is", () => {
    const t = tallyWeek({ "2026-3-2": { xk3f9a2: { checks: { "Pages read": true }, _type: "practices" } } }, PRACTICES, WED);
    expect(t.rows[1].count).toBe(1);
  });

  it("keeps counting a practice that was ticked this week but has left the scorecard", () => {
    const t = tallyWeek({ "2026-3-2": practicesOn({ "Old name": true }) }, PRACTICES, WED);
    expect(t.rows.map(r => r.name)).toEqual(["Morning stretch", "Pages read", "Old name"]);
    expect(t.rows[2]).toEqual({ name: "Old name", target: "", count: 1, days: ["Mon"] });
  });
});

describe("weekCopyBlock", () => {
  const days = {
    "2026-3-2": {
      ...practicesOn({ "Morning stretch": true }),
      priorities: { priorities: [{ text: "Plant bed one", done: true }, { text: "Call the nursery", done: false }, { text: "", done: false }], _type: "priorities" },
      build: { build: "Trellis", steps: [{ text: "cut", done: true }, { text: "fix", done: false }], _type: "planner" },
    },
  };
  const block = weekCopyBlock({ week: { practices: PRACTICES }, days, date: WED });

  it("heads the block with the week and the day it was copied", () => {
    expect(block.split("\n")[0]).toBe("DAYMASTER WEEK · Mar 2 – Mar 8 · as of Wed Mar 4");
  });

  it("lists every practice with its count, target and the days behind it", () => {
    expect(block).toContain("- Morning stretch: 1 (target 7) — Mon");
    expect(block).toContain("- Pages read: 0 (target 5)");
  });

  it("says which days are unknown rather than calling them zero", () => {
    expect(block).toContain("Not recorded (unknown, not zero): Tue, Wed");
  });

  it("includes each day's priorities and build, skipping blanks", () => {
    expect(block).toContain("Mon Mar 2");
    expect(block).toContain("  [x] Plant bed one");
    expect(block).toContain("  [ ] Call the nursery");
    expect(block).toContain("  Build: Trellis (1/2 steps)");
  });

  it("still produces a block with no week loaded", () => {
    expect(weekCopyBlock({ week: null, days: {}, date: WED })).toContain("DAYMASTER WEEK · Mar 2 – Mar 8");
  });
});

describe("pasteWeek", () => {
  beforeEach(() => {
    const mem = new Map();
    const ls = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k), clear: () => mem.clear() };
    globalThis.localStorage = ls; window.localStorage = ls;
    resetWeekState();
  });

  it("stores the parsed plan on this device, and none of the rest of the page", () => {
    const ok = pasteWeek("# Direction\nFinish the garden.\n## Private reflections\nFeeling scattered.\n## Flexible week map\n- Monday: plant.");
    expect(ok).toBe(true);
    const saved = JSON.parse(localStorage.getItem(WEEK_KEY));
    expect(saved.source).toBe("paste");
    expect(saved.week.direction).toBe("Finish the garden.");
    expect(saved.week.map).toEqual([{ label: "Monday", text: "plant." }]);
    expect(localStorage.getItem(WEEK_KEY)).not.toContain("scattered");
  });

  it("refuses text with no plan in it and leaves what was there alone", () => {
    pasteWeek("# Direction\nFinish the garden.");
    const before = localStorage.getItem(WEEK_KEY);
    expect(pasteWeek("nothing useful here")).toBe(false);
    expect(localStorage.getItem(WEEK_KEY)).toBe(before);
  });
});
