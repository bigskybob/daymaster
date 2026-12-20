import { describe, it, expect, beforeEach, vi } from "vitest";
import worker from "../worker/src/index.js";
import { parseToday, isEmptyToday } from "../src/lib/todayparse.js";

// GET /today and its parser, with Google and Notion stubbed. The feed content is
// made up — nothing personal belongs in a public repo's fixtures.
const ENV = {
  NOTION_TOKEN: "secret-ntn",
  GOOGLE_CLIENT_ID: "client-123",
  OWNER_EMAIL: "owner@example.com",
  ALLOWED_ORIGIN: "https://bigskybob.github.io",
  TODAY_DB_ID: "today-db",
};

const ok = body => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const rt = text => [{ plain_text: text }];
const block = (type, text) => ({ id: `${type}-${text.slice(0, 6)}`, type, [type]: { rich_text: rt(text) } });

const ROW = { id: "row-1", object: "page", last_edited_time: "2026-03-03T14:15:00.000Z" };
const FEED_BLOCKS = [
  block("heading_2", "Needs you"),
  block("to_do", "Answer the plumber about Tuesday"),
  block("bulleted_list_item", "Sign the field trip form"),
  block("heading_2", "Today"),
  block("bulleted_list_item", "9:00 AM: focused block"),
  block("paragraph", "Errands after lunch"),
  block("heading_2", "Empty section"),
];

function mockFetch(routes) {
  return vi.fn(async (url, opts = {}) => {
    const u = String(url);
    for (const [match, handler] of routes) if (u.includes(match)) return handler(u, opts);
    return new Response("unmatched", { status: 500 });
  });
}
const goodToken = ["tokeninfo", () => ok({ aud: "client-123", email: "owner@example.com" })];
const get = (path, env = ENV) => worker.fetch(new Request(`https://w${path}`, { headers: { Authorization: "Bearer t" } }), env);

beforeEach(() => { vi.restoreAllMocks(); });

describe("parseToday", () => {
  it("turns headings into sections and list lines into items", () => {
    const t = parseToday("## Needs you\n- Reply to the school\n- [ ] Call the vet\n## Tonight\n1. Tacos");
    expect(t.sections).toEqual([
      { title: "Needs you", items: ["Reply to the school", "Call the vet"] },
      { title: "Tonight", items: ["Tacos"] },
    ]);
  });

  it("keeps a stray paragraph as an item, strips markdown, and drops empty sections", () => {
    const t = parseToday("Before any heading\n## A\n**Bold** [link](https://example.com)\n## B");
    expect(t.sections).toEqual([
      { title: "", items: ["Before any heading"] },
      { title: "A", items: ["Bold link"] },
    ]);
  });

  it("drops repeated lines and caps long ones", () => {
    const long = "x".repeat(400);
    const t = parseToday(`## A\n- same\n- same\n- ${long}`);
    expect(t.sections[0].items[0]).toBe("same");
    expect(t.sections[0].items).toHaveLength(2);
    expect(t.sections[0].items[1].length).toBeLessThanOrEqual(240);
  });

  it("knows an empty feed", () => {
    expect(isEmptyToday(parseToday(""))).toBe(true);
    expect(isEmptyToday(parseToday("## Only a heading"))).toBe(true);
    expect(isEmptyToday(null)).toBe(true);
  });
});

describe("worker: GET /today", () => {
  it("401s without a valid owner token, like every other route", async () => {
    global.fetch = mockFetch([["tokeninfo", () => ok({ aud: "client-123", email: "intruder@example.com" })]]);
    expect((await get("/today?today=2026-3-3")).status).toBe(401);
  });

  it("answers quietly when the database isn't configured", async () => {
    global.fetch = mockFetch([goodToken]);
    const { TODAY_DB_ID, ...env } = ENV;
    const res = await get("/today?today=2026-3-3", env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ today: null, reason: "not_configured" });
  });

  it("says no_access when Notion 404s the database — it was never shared", async () => {
    global.fetch = mockFetch([goodToken, ["databases/today-db/query", () => new Response(JSON.stringify({ code: "object_not_found" }), { status: 404 })]]);
    expect(await (await get("/today?today=2026-3-3")).json()).toEqual({ today: null, reason: "no_access" });
  });

  it("says no_today when nothing has been written for the day", async () => {
    global.fetch = mockFetch([goodToken, ["databases/today-db/query", () => ok({ results: [] })]]);
    expect(await (await get("/today?today=2026-3-3")).json()).toEqual({ today: null, reason: "no_today" });
  });

  it("asks Notion for the app's own date, padded, newest row first", async () => {
    let sent = null;
    global.fetch = mockFetch([goodToken,
      ["databases/today-db/query", (u, opts) => { sent = JSON.parse(opts.body); return ok({ results: [] }); }]]);
    await get("/today?today=2026-3-3");
    expect(sent.filter).toEqual({ property: "Date", date: { equals: "2026-03-03" } });
    expect(sent.sorts[0]).toEqual({ timestamp: "last_edited_time", direction: "descending" });
    expect(sent.page_size).toBe(1);
  });

  it("returns the day's feed, parsed into sections", async () => {
    global.fetch = mockFetch([goodToken,
      ["databases/today-db/query", () => ok({ results: [ROW] })],
      ["blocks/row-1/children", () => ok({ results: FEED_BLOCKS, has_more: false })]]);
    const res = await get("/today?today=2026-3-3");
    expect(res.status).toBe(200);
    const { today, fetchedAt } = await res.json();
    expect(typeof fetchedAt).toBe("number");
    expect(today.date).toBe("2026-03-03");
    expect(today.url).toBe("https://www.notion.so/row1");
    expect(today.lastEdited).toBe("2026-03-03T14:15:00.000Z");
    expect(today.sections).toEqual([
      { title: "Needs you", items: ["Answer the plumber about Tuesday", "Sign the field trip form"] },
      { title: "Today", items: ["9:00 AM: focused block", "Errands after lunch"] },
    ]);
  });

  it("says empty_today when the row has headings but no items", async () => {
    global.fetch = mockFetch([goodToken,
      ["databases/today-db/query", () => ok({ results: [ROW] })],
      ["blocks/row-1/children", () => ok({ results: [block("heading_2", "Needs you")], has_more: false })]]);
    expect(await (await get("/today?today=2026-3-3")).json()).toEqual({ today: null, reason: "empty_today" });
  });

  it("passes a Notion failure through as an error, not as an empty feed", async () => {
    global.fetch = mockFetch([goodToken, ["databases/today-db/query", () => new Response(JSON.stringify({ code: "rate_limited" }), { status: 429 })]]);
    const res = await get("/today?today=2026-3-3");
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("notion");
  });
});

describe("errorReason", async () => {
  const { errorReason } = await import("../src/lib/today.js");
  it("shows Notion's code and the start of its message", () => {
    const r = errorReason({ status: 400 }, { error: "notion", detail: { code: "validation_error", message: "Could not find property with name or id: Date." } });
    expect(r).toBe("Notion 400 validation_error: Could not find property with name or id: Date.");
  });
  it("keeps unauthorized and plain errors as they were", () => {
    expect(errorReason({ status: 401 }, { error: "unauthorized" })).toBe("unauthorized");
    expect(errorReason({ status: 502 }, { error: "slack" })).toBe("slack");
    expect(errorReason({ status: 500 }, {})).toBe("500");
  });
});
