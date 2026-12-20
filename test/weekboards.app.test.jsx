// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../src/App.jsx";
import { emptyStore, migrateLayout } from "../src/lib/store.js";
import { setAutoAll } from "../src/lib/daytypes.js";
import { applyWeekBoards, WEEKDAY_KEY, WEEKEND_KEY } from "../src/lib/weekboards.js";
import { resetWeekState, WEEK_KEY } from "../src/lib/week.js";

// Mounts the real App to prove the three things the pure tests can't:
//   #117 — an edit lands on the board ON SCREEN, not on store.activeLayout
//   the ❖ Week boards action end to end, from the button to the rendered board
//   the week tile + practices list rendering a week and recording ticks by name
const LOCAL = "daymaster-v2-local";
const savedStore = () => JSON.parse(localStorage.getItem(LOCAL));
const tileCount = layout => layout.columns.reduce((n, c) => n + c.tiles.length, 0);

// A made-up week, as lib/week.js caches it.
const WEEK = {
  v: 1, title: "Week of March 2 – March 8, 2026", start: "2026-03-02", end: "2026-03-08", status: "Committed",
  direction: "Finish the garden.",
  outcomes: [{ title: "Beds are planted by Friday", detail: "seedlings in." }],
  focus: [{ mode: "Advance", text: "Garden beds" }],
  no: ["Buying more seeds."],
  map: [{ label: "Tuesday", text: "second bed, then the trellis." }, { label: "Weekend", text: "shed pass." }],
  practices: [{ name: "Morning stretch", target: "7" }, { name: "Pages read", target: "5" }],
};

describe("App — week boards + rendered-board edits", () => {
  const mount = async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    await act(async () => { createRoot(container).render(React.createElement(App)); });
    return container;
  };
  const click = async el => { await act(async () => { el.click(); }); };
  const buttonWith = (container, text) => [...container.querySelectorAll("button")].find(b => b.textContent.includes(text));
  const seed = store => localStorage.setItem(LOCAL, JSON.stringify(store));

  beforeEach(() => {
    global.fetch = () => new Promise(() => {});
    window.fetch = global.fetch;
    const mem = new Map();
    const ls = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k), clear: () => mem.clear() };
    globalThis.localStorage = ls; window.localStorage = ls;
    resetWeekState();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("#117 — a tile added while the calendar is showing another board lands on THAT board", async () => {
    vi.setSystemTime(new Date(2026, 7, 22, 9, 0));               // Saturday
    const store = migrateLayout(emptyStore());
    store.layouts = setAutoAll(store.layouts, true);              // calendar picks boards
    store.activeLayout = "default";                               // …but the stored key says Daily
    seed(store);
    const before = { weekend: tileCount(store.layouts.weekend), def: tileCount(store.layouts.default) };

    const container = await mount();
    expect(container.innerHTML).toContain("Family Plans");        // the weekend board is on screen

    await click(buttonWith(container, "✎ Layout"));
    await click([...container.querySelectorAll("button")].find(b => b.title === "Notes"));

    const after = savedStore();
    expect(tileCount(after.layouts.weekend)).toBe(before.weekend + 1);
    expect(tileCount(after.layouts.default)).toBe(before.def);     // used to grow instead
  });

  it("#117 — 🗑 Delete removes the board on screen, not the stored one", async () => {
    vi.setSystemTime(new Date(2026, 7, 22, 9, 0));               // Saturday → weekend board
    const store = migrateLayout(emptyStore());
    store.layouts = setAutoAll(store.layouts, true);
    store.activeLayout = "default";
    seed(store);
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const container = await mount();
    await click(buttonWith(container, "✎ Layout"));
    await click(buttonWith(container, "🗑 Delete"));

    const after = savedStore();
    expect(after.layouts.weekend).toBeUndefined();
    expect(after.layouts.default).toBeTruthy();
  });

  it("❖ Week boards: one confirm adds the two boards, switches the rest off, and shows today's", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));                // Tuesday
    seed(migrateLayout(emptyStore()));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    const container = await mount();
    expect(container.innerHTML).toContain("Mise-en-place");       // the old Daily board
    await click(buttonWith(container, "✎ Layout"));
    await click(buttonWith(container, "❖ Week boards"));
    expect(confirm).toHaveBeenCalledOnce();

    const html = container.innerHTML;
    expect(html).toContain("Mise-en-place");                     // carried onto the week board
    expect(html).toContain("Today's 3");
    expect(html).toContain("Today's build");
    expect(html).not.toContain("Add Project");                    // the week boards opt out of the quick-add
    // The week tile: today's line from the map, the outcomes, focus and no-list.
    expect(html).toContain("Today · Tuesday");
    expect(html).toContain("second bed, then the trellis.");
    expect(html).toContain("Beds are planted by Friday");
    expect(html).toContain("Garden beds");
    expect(html).toContain("Buying more seeds.");
    // The practices list, from the week's scorecard.
    expect(html).toContain("Morning stretch");
    expect(html).toContain("Practices · 0/2");

    const after = savedStore();
    expect(after.layouts[WEEKDAY_KEY].auto).toBe(true);
    expect(after.layouts.default.archived).toBe(true);
    expect(after.layouts.solo.archived).toBe(true);

    // In the day view the picker offers only the boards that are on.
    const options = [...container.querySelectorAll("select option")].map(o => o.textContent);
    expect(options).toEqual(["Weekday · Mon · Tue · Wed · Thu · Fri", "Weekend · Sun · Sat"]);
  });

  it("cancelling the confirm changes nothing", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));
    seed(migrateLayout(emptyStore()));
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const container = await mount();
    await click(buttonWith(container, "✎ Layout"));
    await click(buttonWith(container, "❖ Week boards"));
    expect(savedStore().layouts[WEEKDAY_KEY]).toBeUndefined();
    expect(savedStore().layouts.default.archived).toBeUndefined();
  });

  it("shows the Weekend board on Saturday, with the weekend line from the map", async () => {
    vi.setSystemTime(new Date(2026, 2, 7, 9, 0));                // Saturday
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    const html = (await mount()).innerHTML;
    expect(html).toContain("Home &amp; family");
    expect(html).not.toContain("Today's build");
    expect(html).toContain("Today · Saturday");
    expect(html).toContain("shed pass.");
  });

  it("records a practice tick under the practice's name, in today's data", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));                // Tue 2026-3-3
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    const container = await mount();

    const label = [...container.querySelectorAll("label")].find(l => l.textContent.includes("Pages read"));
    await click(label.querySelector("input"));

    expect(container.innerHTML).toContain("Practices · 1/2");
    expect(savedStore().days["2026-3-3"].practices).toMatchObject({ checks: { "Pages read": true }, _type: "practices" });
  });

  it("says so, quietly, when the week on hand is an earlier one", async () => {
    vi.setSystemTime(new Date(2026, 2, 10, 9, 0));               // the Tuesday AFTER the cached week
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    expect((await mount()).innerHTML).toContain("this week's page isn't written yet");
  });

  it("with no week loaded, the tiles explain themselves and offer the paste box", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    const container = await mount();
    expect(container.innerHTML).toContain("This week's plan shows here");
    expect(container.innerHTML).toContain("comes from the scorecard");

    await click(buttonWith(container, "Paste week page"));
    const box = container.querySelector("textarea[placeholder^='Paste the week page']");
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
    await act(async () => {
      setValue.call(box, "# Direction\nFinish the garden.\n## Flexible week map\n- Tuesday: second bed.");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(buttonWith(container, "Use this"));
    expect(container.innerHTML).toContain("Finish the garden.");
    expect(container.innerHTML).toContain("second bed.");
  });

  it("folds the plan to today's line and remembers the choice on this device", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    const container = await mount();
    expect(container.innerHTML).toContain("Garden beds");          // unfolded by default on a wide screen

    await click(buttonWith(container, "The plan"));
    expect(container.innerHTML).not.toContain("Garden beds");
    expect(container.innerHTML).not.toContain("Buying more seeds.");
    expect(container.innerHTML).toContain("second bed, then the trellis.");   // today's line stays
    expect(container.innerHTML).toContain("The plan · 1 outcome");
    expect(localStorage.getItem("daymaster-week-open")).toBe("0");
  });

  it("starts folded on a narrow screen", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));
    seed(applyWeekBoards(migrateLayout(emptyStore())));
    localStorage.setItem(WEEK_KEY, JSON.stringify({ week: WEEK, source: "paste", fetchedAt: Date.now() }));
    window.matchMedia = () => ({ matches: true });
    try {
      const html = (await mount()).innerHTML;
      expect(html).toContain("second bed, then the trellis.");
      expect(html).not.toContain("Garden beds");
    } finally { delete window.matchMedia; }
  });

  it("keeps a board that is switched off out of the day view even when it is the stored one", async () => {
    vi.setSystemTime(new Date(2026, 2, 3, 9, 0));
    const store = migrateLayout(emptyStore());
    store.layouts.default.archived = true;                       // off, but still activeLayout
    store.activeLayout = "default";
    seed(store);
    const html = (await mount()).innerHTML;
    expect(html).not.toContain("Delayed Google / Amazon");        // a tile only Daily has
  });
});
