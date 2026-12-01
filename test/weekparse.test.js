import { describe, it, expect } from "vitest";
import {
  parseWeek, parseWeekTitle, isEmptyWeek, weekCoversDate, todayLine, toISODate,
} from "../src/lib/weekparse.js";

// A made-up week page in the shape the parser reads. Deliberately generic: this
// repo is public, and no real week belongs in a fixture.
const PAGE = `Planning status: Committed

# Direction

Primary emphasis: finish the garden. Secondary: catch up on reading.

## Three committed outcomes — March 1

- Beds are planted by Friday: seedlings in, labels up, watering set.
- Read two chapters of the long book
- Clear the shed: one pass, no sorting marathon.

## Weekly scorecard

Unknown means not yet reported, not zero.

| Practice | Target | Actual |
| --- | --- | --- |
| Morning stretch | 7 | — |
| Pages read | 5 × 20 | — |
| Shed sessions | 2–3 | — |

## Daily rhythm

Morning: stretch, then the garden.

## Project focus — committed weekly allocation

| Mode | Projects / steps |
| --- | --- |
| Advance | Garden beds; the long book |
| Park | New hobbies |

## What I am saying no to

- Buying more seeds this week.
- Reorganizing the whole shed.

## Private reflections

Feeling scattered and a bit tired; this line must never leave the parser.

## Flexible week map

- Monday: plant the first bed; read one chapter.
- Tuesday: second bed.
- Weekend: shed pass, family time.

This is a suggested ordering, not fixed appointments.

## End-of-week review

What worked? What carries forward?
`;

describe("parseWeekTitle", () => {
  it("reads a full two-month title", () => {
    expect(parseWeekTitle("Week of November 30 – December 6, 2026")).toEqual({ start: "2026-11-30", end: "2026-12-06" });
  });

  it("reads a same-month title with the second month omitted, and a plain hyphen", () => {
    expect(parseWeekTitle("Week of March 2-8, 2026")).toEqual({ start: "2026-03-02", end: "2026-03-08" });
    expect(parseWeekTitle("🌱 Week of Mar 2 – Mar 8, 2026")).toEqual({ start: "2026-03-02", end: "2026-03-08" });
  });

  it("puts the start in the previous year when the week crosses New Year", () => {
    expect(parseWeekTitle("Week of December 28 – January 3, 2027")).toEqual({ start: "2026-12-28", end: "2027-01-03" });
  });

  it("falls back to the given year when the title has none", () => {
    expect(parseWeekTitle("Week of June 1 – June 7", new Date(2031, 0, 1))).toEqual({ start: "2031-06-01", end: "2031-06-07" });
  });

  it("returns null for anything that isn't a week title", () => {
    expect(parseWeekTitle("Running notes")).toBe(null);
    expect(parseWeekTitle("")).toBe(null);
    expect(parseWeekTitle("Week of Smarch 2 – 8")).toBe(null);
  });
});

describe("parseWeek", () => {
  const week = parseWeek(PAGE, { title: "Week of March 2 – March 8, 2026" });

  it("reads the status, title and date range", () => {
    expect(week.status).toBe("Committed");
    expect(week.start).toBe("2026-03-02");
    expect(week.end).toBe("2026-03-08");
  });

  it("reads the direction as one line", () => {
    expect(week.direction).toBe("Primary emphasis: finish the garden. Secondary: catch up on reading.");
  });

  it("splits each outcome into a short title and its detail", () => {
    expect(week.outcomes).toEqual([
      { title: "Beds are planted by Friday", detail: "seedlings in, labels up, watering set." },
      { title: "Read two chapters of the long book", detail: "" },
      { title: "Clear the shed", detail: "one pass, no sorting marathon." },
    ]);
  });

  it("reads the scorecard into practices with their targets, skipping the separator row", () => {
    expect(week.practices).toEqual([
      { name: "Morning stretch", target: "7" },
      { name: "Pages read", target: "5 × 20" },
      { name: "Shed sessions", target: "2–3" },
    ]);
  });

  it("reads project focus rows and the no-list", () => {
    expect(week.focus).toEqual([
      { mode: "Advance", text: "Garden beds; the long book" },
      { mode: "Park", text: "New hobbies" },
    ]);
    expect(week.no).toEqual(["Buying more seeds this week.", "Reorganizing the whole shed."]);
  });

  it("reads only the day lines from the week map, not the paragraph under it", () => {
    expect(week.map).toEqual([
      { label: "Monday", text: "plant the first bed; read one chapter." },
      { label: "Tuesday", text: "second bed." },
      { label: "Weekend", text: "shed pass, family time." },
    ]);
  });

  it("keeps nothing from sections it does not know — reflections never leave the parser", () => {
    const out = JSON.stringify(week);
    expect(out).not.toContain("scattered");
    expect(out).not.toContain("What worked");
    expect(out).not.toContain("stretch, then the garden");   // Daily rhythm is not a board section
  });

  it("groups practices when the scorecard carries a Group column", () => {
    const grouped = parseWeek(`## Weekly scorecard
| Practice | Group | Target | Actual |
| --- | --- | --- | --- |
| Morning stretch | Body | 7 | — |
| Pages read | Mind | 5 | — |`);
    expect(grouped.practices).toEqual([
      { name: "Morning stretch", target: "7", group: "Body" },
      { name: "Pages read", target: "5", group: "Mind" },
    ]);
  });

  it("parses a page pasted as plain text, with no # marks and tab-separated tables", () => {
    const pasted = [
      "Week of March 2 – March 8, 2026",
      "Planning status: Draft",
      "Direction",
      "Finish the garden.",
      "Three committed outcomes",
      "Beds are planted by Friday",
      "Weekly scorecard",
      "Practice\tTarget\tActual",
      "Morning stretch\t7\t—",
      "What I am saying no to",
      "Buying more seeds.",
      "Flexible week map",
      "Monday: plant the first bed.",
    ].join("\n");
    const w = parseWeek(pasted);
    expect(w.title).toBe("Week of March 2 – March 8, 2026");
    expect(w.start).toBe("2026-03-02");
    expect(w.status).toBe("Draft");
    expect(w.direction).toBe("Finish the garden.");
    expect(w.outcomes).toEqual([{ title: "Beds are planted by Friday", detail: "" }]);
    expect(w.practices).toEqual([{ name: "Morning stretch", target: "7" }]);
    expect(w.no).toEqual(["Buying more seeds."]);
    expect(w.map).toEqual([{ label: "Monday", text: "plant the first bed." }]);
  });

  it("treats <br /> as a line break and strips inline markdown", () => {
    const w = parseWeek("# Direction\n**Primary:** the garden.<br />Secondary: [reading](https://example.com).");
    expect(w.direction).toBe("Primary: the garden. Secondary: reading.");
  });

  it("returns an empty week for text that isn't a week page", () => {
    expect(isEmptyWeek(parseWeek("just some notes\nwith nothing in them"))).toBe(true);
    expect(isEmptyWeek(parseWeek(""))).toBe(true);
    expect(isEmptyWeek(null)).toBe(true);
    expect(isEmptyWeek(week)).toBe(false);
  });
});

describe("reading the week for a given day", () => {
  const week = parseWeek(PAGE, { title: "Week of March 2 – March 8, 2026" });

  it("knows whether a date falls inside the week", () => {
    expect(weekCoversDate(week, new Date(2026, 2, 2))).toBe(true);    // Mon
    expect(weekCoversDate(week, new Date(2026, 2, 8))).toBe(true);    // Sun
    expect(weekCoversDate(week, new Date(2026, 2, 9))).toBe(false);   // next Mon
    expect(weekCoversDate({ ...week, start: null }, new Date())).toBe(null);
  });

  it("picks the day's own line, and Weekend on Saturday and Sunday", () => {
    expect(todayLine(week, new Date(2026, 2, 2)).text).toContain("first bed");   // Mon
    expect(todayLine(week, new Date(2026, 2, 3)).label).toBe("Tuesday");
    expect(todayLine(week, new Date(2026, 2, 7)).label).toBe("Weekend");         // Sat
    expect(todayLine(week, new Date(2026, 2, 8)).label).toBe("Weekend");         // Sun
  });

  it("returns null on a day the map says nothing about", () => {
    expect(todayLine(week, new Date(2026, 2, 4))).toBe(null);                    // Wed
    expect(todayLine({ map: [] }, new Date())).toBe(null);
  });

  it("normalizes the app's unpadded day keys to ISO dates", () => {
    expect(toISODate("2026-3-9")).toBe("2026-03-09");
    expect(toISODate("2026-12-01")).toBe("2026-12-01");
    expect(toISODate(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(toISODate("nope")).toBe(null);
  });
});
