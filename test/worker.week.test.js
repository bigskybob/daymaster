import { describe, it, expect, beforeEach, vi } from "vitest";
import worker, { blocksToMarkdown, pickWeekPage } from "../worker/src/index.js";

// GET /week with Google and Notion stubbed. The page content is made up — no real
// week belongs in a public repo's fixtures.
const ENV = {
  NOTION_TOKEN: "secret-ntn",
  GOOGLE_CLIENT_ID: "client-123",
  OWNER_EMAIL: "owner@example.com",
  ALLOWED_ORIGIN: "https://bigskybob.github.io",
  WEEK_HUB_PAGE_ID: "hub-1",
};

const ok = body => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const rt = text => [{ plain_text: text }];
const block = (type, text, extra = {}) => ({ id: `${type}-${text.slice(0, 6)}`, type, [type]: { rich_text: rt(text) }, ...extra });
const childPage = (id, title) => ({ id, type: "child_page", child_page: { title }, last_edited_time: "2026-03-01T22:00:00.000Z" });
const row = cells => ({ type: "table_row", table_row: { cells: cells.map(rt) } });

const HUB = [
  block("paragraph", "How the weekly review works."),
  childPage("week-old", "Week of February 23 – March 1, 2026"),
  childPage("week-now", "Week of March 2 – March 8, 2026"),
];

const WEEK_BLOCKS = [
  block("paragraph", "Planning status: Committed"),
  block("heading_1", "Direction"),
  block("paragraph", "Finish the garden."),
  block("heading_2", "Three committed outcomes — March 1"),
  block("bulleted_list_item", "Beds are planted by Friday: seedlings in."),
  block("heading_2", "Weekly scorecard"),
  { id: "table-score", type: "table", table: { table_width: 3, has_column_header: true }, has_children: true },
  block("heading_2", "Private reflections"),
  block("paragraph", "Feeling scattered this week."),
  block("heading_2", "Flexible week map"),
  block("bulleted_list_item", "Monday: plant the first bed."),
  block("bulleted_list_item", "Weekend: shed pass."),
];

const SCORE_ROWS = [row(["Practice", "Target", "Actual"]), row(["Morning stretch", "7", "—"]), row(["Pages read", "5", "—"])];

function mockFetch(routes) {
  return vi.fn(async (url, opts = {}) => {
    const u = String(url);
    for (const [match, handler] of routes) if (u.includes(match)) return handler(u, opts);
    return new Response("unmatched", { status: 500 });
  });
}
const goodToken = ["tokeninfo", () => ok({ aud: "client-123", email: "owner@example.com" })];
const notionRoutes = () => [
  goodToken,
  ["blocks/hub-1/children", () => ok({ results: HUB, has_more: false })],
  ["blocks/week-now/children", () => ok({ results: WEEK_BLOCKS, has_more: false })],
  ["blocks/week-old/children", () => ok({ results: [block("heading_1", "Direction"), block("paragraph", "Last week's plan.")], has_more: false })],
  ["blocks/table-score/children", () => ok({ results: SCORE_ROWS, has_more: false })],
];
const get = (path, env = ENV) => worker.fetch(new Request(`https://w${path}`, { headers: { Authorization: "Bearer t" } }), env);

beforeEach(() => { vi.restoreAllMocks(); });

describe("worker: blocksToMarkdown", () => {
  it("keeps heading marks, turns list items into bullets and table rows into pipe rows", () => {
    const md = blocksToMarkdown(WEEK_BLOCKS, { "table-score": SCORE_ROWS });
    expect(md).toContain("# Direction");
    expect(md).toContain("## Weekly scorecard");
    expect(md).toContain("- Monday: plant the first bed.");
    expect(md).toContain("| Morning stretch | 7 | — |");
  });

  it("flattens a line break inside a list item, and a pipe inside a table cell", () => {
    const md = blocksToMarkdown(
      [block("bulleted_list_item", "first line\nsecond line"), { id: "t", type: "table", table: {} }],
      { t: [row(["a | b", "c"])] });
    expect(md).toContain("- first line second line");
    expect(md).toContain("| a / b | c |");
  });

  it("ignores block types it doesn't know rather than failing on them", () => {
    expect(blocksToMarkdown([{ id: "d", type: "divider", divider: {} }, { id: "x", type: "unsupported" }])).toBe("");
  });
});

describe("worker: pickWeekPage", () => {
  const pages = [
    { id: "a", title: "Week of February 23 – March 1, 2026" },
    { id: "b", title: "Week of March 2 – March 8, 2026" },
    { id: "c", title: "Week of March 9 – March 15, 2026" },
    { id: "n", title: "Notes" },
  ];

  it("picks the week whose dates cover today — on its first and its last day", () => {
    expect(pickWeekPage(pages, "2026-03-02").id).toBe("b");
    expect(pickWeekPage(pages, "2026-03-08").id).toBe("b");
  });

  it("falls back to the most recent week already begun when this week has no page yet", () => {
    expect(pickWeekPage(pages.slice(0, 2), "2026-03-10").id).toBe("b");
  });

  it("never picks an undated page, and returns null when there is no week page at all", () => {
    expect(pickWeekPage([{ id: "n", title: "Notes" }], "2026-03-02")).toBe(null);
    expect(pickWeekPage([], "2026-03-02")).toBe(null);
  });
});

describe("worker: GET /week", () => {
  it("401s without a valid owner token, like every other route", async () => {
    global.fetch = mockFetch([["tokeninfo", () => ok({ aud: "client-123", email: "intruder@example.com" })]]);
    expect((await get("/week?today=2026-3-3")).status).toBe(401);
  });

  it("answers quietly when the hub page isn't configured", async () => {
    global.fetch = mockFetch([goodToken]);
    const { WEEK_HUB_PAGE_ID, ...env } = ENV;
    const res = await get("/week?today=2026-3-3", env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ week: null, reason: "not_configured" });
  });

  it("says no_access when Notion 404s the hub — the integration was never given the page", async () => {
    global.fetch = mockFetch([goodToken, ["blocks/hub-1/children", () => new Response(JSON.stringify({ code: "object_not_found" }), { status: 404 })]]);
    const res = await get("/week?today=2026-3-3");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ week: null, reason: "no_access" });
  });

  it("returns this week's plan, parsed, using the app's own date", async () => {
    global.fetch = mockFetch(notionRoutes());
    const res = await get("/week?today=2026-3-3");          // unpadded, as the app sends it
    expect(res.status).toBe(200);
    const { week, fetchedAt } = await res.json();
    expect(typeof fetchedAt).toBe("number");
    expect(week.title).toBe("Week of March 2 – March 8, 2026");
    expect(week.start).toBe("2026-03-02");
    expect(week.status).toBe("Committed");
    expect(week.direction).toBe("Finish the garden.");
    expect(week.outcomes).toEqual([{ title: "Beds are planted by Friday", detail: "seedlings in." }]);
    expect(week.practices).toEqual([{ name: "Morning stretch", target: "7" }, { name: "Pages read", target: "5" }]);
    expect(week.map.map(m => m.label)).toEqual(["Monday", "Weekend"]);
    expect(week.url).toBe("https://www.notion.so/weeknow");
    expect(week.lastEdited).toBe("2026-03-01T22:00:00.000Z");
  });

  it("never returns the page's private sections", async () => {
    global.fetch = mockFetch(notionRoutes());
    const text = await (await get("/week?today=2026-3-3")).text();
    expect(text).not.toContain("scattered");
    expect(text).not.toContain("Private reflections");
  });

  it("reads last week's page when asked for a date in it", async () => {
    global.fetch = mockFetch(notionRoutes());
    const { week } = await (await get("/week?today=2026-2-25")).json();
    expect(week.direction).toBe("Last week's plan.");
  });

  it("says no_week_page when the hub has no dated subpage", async () => {
    global.fetch = mockFetch([goodToken, ["blocks/hub-1/children", () => ok({ results: [block("paragraph", "empty hub")], has_more: false })]]);
    expect(await (await get("/week?today=2026-3-3")).json()).toEqual({ week: null, reason: "no_week_page" });
  });

  it("passes a Notion failure through as an error, not as an empty week", async () => {
    global.fetch = mockFetch([goodToken, ["blocks/hub-1/children", () => new Response(JSON.stringify({ code: "rate_limited" }), { status: 429 })]]);
    const res = await get("/week?today=2026-3-3");
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("notion");
  });
});
