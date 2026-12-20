// Daymaster API proxy — Cloudflare Worker.
//
// Why this exists: Daymaster is a static GitHub Pages SPA. Browsers block direct
// calls to the Notion API (CORS) and we must not ship the Notion token in
// client-side JS. This Worker holds the secret server-side, adds CORS, and only
// answers requests that carry a valid Google access token minted by the app.
//
// Endpoints (all require `Authorization: Bearer <google_access_token>`):
//   POST /ideas   { text }   → add a paragraph under the Incoming Ideas page's
//                              "Ideas" heading (falls back to page end)          (#40)
//   GET  /links              → query a Notion DB → [{label,url}]                (#50)
//   GET  /projects           → Mission Control feed rows                        (#88)
//   POST /capture { text }   → post to the ClipJob Slack door as the owner    (#112)
//   GET  /week               → this week's plan, parsed from the weekly hub page
//   GET  /today              → today's feed, from the "Daymaster Today" database
//
// Env (set via wrangler.toml [vars] and `wrangler secret put`):
//   NOTION_TOKEN           (secret)  Notion internal integration token
//   GOOGLE_CLIENT_ID       (var)     app OAuth client id — token audience must match
//   OWNER_EMAIL            (var,opt)  if set, only tokens carrying exactly this email pass
//   ALLOWED_ORIGIN         (var)     e.g. https://bigskybob.github.io
//   INCOMING_IDEAS_PAGE_ID (var)     Notion page id appended to by /ideas
//   FAVORITES_DB_ID        (var,opt)  Notion database id queried by /links
//   FAVORITES_FILTER       (var,opt)  JSON Notion filter applied to /links
//   PROJECTS_DB_ID         (var,opt)  Mission Control Projects db queried by /projects
//   SLACK_USER_TOKEN       (secret)  Slack USER token (xoxp-, chat:write) for /capture
//   SLACK_CAPTURE_CHANNEL  (var,opt)  channel id /capture posts into (#cj-inbox)
//   WEEK_HUB_PAGE_ID       (var,opt)  Notion page whose "Week of …" subpages /week reads
//   TODAY_DB_ID            (var,opt)  Notion database whose dated rows /today reads

import { parseWeek, parseWeekTitle, toISODate } from "../../src/lib/weekparse.js";
import { parseToday, isEmptyToday } from "../../src/lib/todayparse.js";

const NOTION_VERSION = "2022-06-28";

// #88 — /projects. The Worker stays deliberately dumb: it maps and normalizes every
// row and sorts by Last Worked, but does NOT apply the tile's count / sortBy /
// statusFilter. Those are per-tile config (and multiple tiles may differ), so doing
// them client-side keeps ONE cache entry serving every configuration.
const PROJECTS_MAX = 20;          // sanity bound; the board holds ~13
const NEXT_STEP_MAX = 90;         // Next Step runs to 1,400+ chars — never render raw
const PROJECTS_CACHE_TTL = 300;   // seconds; the board changes a few times a day
const PROJECTS_CACHE_KEY = "https://daymaster-api.internal/projects";

// /week. The weekly page changes on Sunday and a little through the week, so a
// ten-minute cache is plenty; the tile's refresh button passes ?fresh=1 to skip it.
const WEEK_CACHE_TTL = 600;
const WEEK_CACHE_KEY = "https://daymaster-api.internal/week";
const WEEK_MAX_TABLES = 4;        // the page carries two (scorecard, project focus)

// /today — one dated row per day in the Daymaster Today database, written each
// morning by a scheduled job. Short cache: a row rewritten mid-morning should show
// up within a couple of minutes, and ?fresh=1 skips the cache entirely.
const TODAY_CACHE_TTL = 120;
const TODAY_CACHE_KEY = "https://daymaster-api.internal/today";

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function json(env, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(env) },
  });
}

// Verify the caller's Google access token via Google's tokeninfo endpoint.
// Returns the token info on success, or null when the token is missing/invalid,
// was not minted by our OAuth client, or (when OWNER_EMAIL is enforced) belongs
// to someone else. Fails closed: with OWNER_EMAIL set, a token that carries no
// email is rejected too — otherwise anyone could mint one from the public client
// id without the email scope and walk past the owner gate.
async function verifyCaller(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  const res = await fetch("https://oauth2.googleapis.com/tokeninfo?access_token=" + encodeURIComponent(token));
  if (!res.ok) return null;
  const info = await res.json();
  const audience = info.aud || info.azp;
  if (env.GOOGLE_CLIENT_ID && audience !== env.GOOGLE_CLIENT_ID) return null;
  if (env.OWNER_EMAIL && info.email !== env.OWNER_EMAIL) return null;
  return info;
}

async function notion(env, path, method, body) {
  const res = await fetch("https://api.notion.com/v1" + path, {
    method,
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// Find the id of the "Ideas" heading on the inbox page so new ideas land under it
// rather than at the very end of the page (after the processing log) — #40 follow-up.
// Returns null if the page can't be read or has no such heading, in which case the
// caller appends to the end (legacy behavior).
async function findIdeasAnchor(env) {
  const r = await notion(env, `/blocks/${env.INCOMING_IDEAS_PAGE_ID}/children`, "GET");
  if (!r.ok) return null;
  for (const block of r.data.results || []) {
    const h = block.type === "heading_2" && block.heading_2;
    if (!h) continue;
    const text = (h.rich_text || []).map(t => t.plain_text).join("").trim().toLowerCase();
    if (text === "ideas") return block.id;
  }
  return null;
}

// #112 — the ClipJob front door. ClipJob is tailnet-only, so a public Pages app
// cannot reach it directly; its Slack Socket Mode listener is the door that IS
// reachable from anywhere. Two constraints shape this helper:
//
//   1. The token MUST be a Slack *user* token (xoxp-). ClipJob's door ignores any
//      message carrying a bot_id and requires the sender to be the owner, so an
//      incoming webhook or bot post would be accepted by Slack and then silently
//      dropped on the ClipJob side — the worst possible failure mode for a
//      capture button.
//   2. It must live server-side. A Slack token shipped in a public SPA bundle is
//      a write handle to the whole workspace for anyone who views source — the
//      same reason NOTION_TOKEN lives here and not in the app.
async function slackPost(env, text) {
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.SLACK_USER_TOKEN}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel: env.SLACK_CAPTURE_CHANNEL, text }),
  });
  const data = await res.json().catch(() => ({}));
  // Slack answers 200 with { ok: false, error: "..." } for application errors
  // (bad token, not_in_channel, missing scope), so the HTTP status on its own
  // never tells you whether the message actually landed.
  return { ok: res.ok && data.ok === true, status: res.status, data };
}

// Map a Notion page → {label, url}: label from the title property, url from a
// "url"-typed property if present, else the page's own Notion URL.
export function pageToLink(page) {
  const props = page.properties || {};
  let label = "";
  let url = page.url || "";
  for (const key of Object.keys(props)) {
    const p = props[key];
    if (p.type === "title" && Array.isArray(p.title)) {
      label = p.title.map(t => t.plain_text).join("").trim() || label;
    }
    if (p.type === "url" && p.url) url = p.url;
  }
  if (!label) return null;
  return { label, url };
}

// --- #88 Mission Control feed helpers -------------------------------------

// The Projects db stores Progress on TWO scales — Vocal Inbox holds 94 while
// Mission Control holds 0.95. Notion's percent format displays both correctly, so
// the inconsistency is invisible in the UI and only bites API consumers: raw, a
// `width: ${p}%` bar renders 0.95 as a 1% sliver next to 94. Normalize to 0–100.
// Ambiguous only at a true 1% (0.01 vs 1), which does not occur in this dataset —
// and a project sitting at exactly 1% reads fine either way.
export function normalizeProgress(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const pct = n > 0 && n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

// Priority values carry their emoji ("🟠 High"). Strip it for logic, the caller
// keeps the raw value for display.
export function stripPriorityEmoji(value) {
  return (value || "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
}

// Next Step is a paragraph, not a line (Chronocheck: 1,430 chars). Prefer the first
// sentence when one fits, else cut on a word boundary. Full text is returned
// separately for hover/tap.
export function firstSentence(text, max = NEXT_STEP_MAX) {
  const t = (text || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  // Cut to the first sentence wherever it ends — one clause reads better on a tile
  // row than two that merely happen to fit under the cap. Requiring whitespace-or-end
  // after the punctuation keeps decimals and ids like "19cffcf2" intact.
  const stop = t.search(/[.!?](\s|$)/);
  const sentence = stop > 0 ? t.slice(0, stop + 1) : t;
  if (sentence.length <= max) return sentence;
  const cut = sentence.lastIndexOf(" ", max);
  return sentence.slice(0, cut > max / 2 ? cut : max).trimEnd() + "…";
}

function plain(prop) {
  const rt = (prop && (prop.rich_text || prop.title)) || [];
  return rt.map(t => t.plain_text).join("").trim();
}

// Map a Notion Projects row → one feed row. Returns null for untitled rows.
export function pageToProject(page) {
  const props = page.properties || {};
  const name = plain(props.Project);
  if (!name) return null;
  const nextStepFull = plain(props["Next Step"]);
  const priorityRaw = (props.Priority && props.Priority.select && props.Priority.select.name) || "";
  return {
    name,
    // The page icon is not a property — it rides on the response as page.icon.emoji,
    // and is what makes the feed scannable. Non-emoji icons (uploaded files) → null.
    icon: (page.icon && page.icon.emoji) || null,
    status: (props.Status && props.Status.select && props.Status.select.name) || null,
    progress: normalizeProgress(props.Progress && props.Progress.number),
    priority: priorityRaw || null,
    priorityLabel: stripPriorityEmoji(priorityRaw) || null,
    lastWorked: (props["Last Worked"] && props["Last Worked"].date && props["Last Worked"].date.start) || null,
    owner: (props["Owner of Next"] && props["Owner of Next"].select && props["Owner of Next"].select.name) || null,
    oneLiner: plain(props["One-Liner"]) || null,
    nextStep: firstSentence(nextStepFull) || null,
    nextStepFull: nextStepFull || null,
    url: (props["Repo / Spec"] && props["Repo / Spec"].url) || page.url || null,
  };
}

// Cache a mapped payload so a phone reload doesn't cost a Notion call. Only ever
// reached AFTER verifyCaller passes, and the Worker is single-owner (OWNER_EMAIL),
// so there is no cross-user leak in a shared entry. Errors are never cached, and
// `keep` lets a caller refuse to cache an answer it expects to change soon (an
// empty week while the page is still unshared, say). `bypass` skips the read but
// still stores the fresh answer.
async function cachedJSON(cacheKey, ttl, produce, { bypass = false, keep = () => true } = {}) {
  const store = typeof caches !== "undefined" && caches.default;
  if (!store) return produce();
  const key = new Request(cacheKey);
  if (!bypass) {
    const hit = await store.match(key);
    if (hit) return hit.json();
  }
  const data = await produce();
  if (data && !data.error && keep(data)) {
    await store.put(key, new Response(JSON.stringify(data), {
      headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${ttl}` },
    }));
  }
  return data;
}

const cachedProjects = produce => cachedJSON(PROJECTS_CACHE_KEY, PROJECTS_CACHE_TTL, produce);

// --- /week helpers ----------------------------------------------------------

const richText = rt => (rt || []).map(t => t.plain_text || "").join("");
const oneLine = s => s.replace(/\s*\n\s*/g, " ").trim();

// Notion blocks → the markdown-ish text parseWeek reads. Headings keep their #
// marks (they are what the parser sections on), list items become "- " lines and
// each table row a "| a | b |" line. `tableRows` maps a table block id to its
// row blocks, which Notion only returns from a second call.
export function blocksToMarkdown(blocks, tableRows = {}) {
  const out = [];
  for (const b of blocks || []) {
    const text = richText((b[b.type] || {}).rich_text);
    switch (b.type) {
      case "heading_1": out.push(`# ${oneLine(text)}`); break;
      case "heading_2": out.push(`## ${oneLine(text)}`); break;
      case "heading_3": out.push(`### ${oneLine(text)}`); break;
      case "bulleted_list_item":
      case "numbered_list_item":
      case "to_do":
        if (text.trim()) out.push(`- ${oneLine(text)}`);
        break;
      case "paragraph":
      case "quote":
      case "callout":
        if (text.trim()) out.push(text);
        break;
      case "table":
        for (const row of tableRows[b.id] || []) {
          const cells = ((row.table_row && row.table_row.cells) || [])
            .map(c => oneLine(richText(c)).replace(/\|/g, "/"));
          out.push(`| ${cells.join(" | ")} |`);
        }
        break;
      default: break;
    }
  }
  return out.join("\n");
}

// Which "Week of …" subpage is this week's? The one whose dates cover `todayISO`;
// failing that (Monday morning before the planning session has been written up)
// the most recent week already begun; failing that, whatever dated page exists.
export function pickWeekPage(pages, todayISO) {
  const now = new Date(`${todayISO}T12:00:00`);
  const dated = (pages || [])
    .map(p => ({ ...p, range: parseWeekTitle(p.title, now) }))
    .filter(p => p.range);
  const covering = dated.find(p => todayISO >= p.range.start && todayISO <= p.range.end);
  if (covering) return covering;
  const begun = dated.filter(p => p.range.start <= todayISO)
    .sort((a, b) => b.range.start.localeCompare(a.range.start));
  return begun[0] || dated[0] || null;
}

// Every child block of a page or table, following Notion's cursor. Bounded so a
// runaway page can't spend the Worker's subrequest budget.
async function listChildren(env, blockId, maxPages = 5) {
  const results = [];
  let cursor = null;
  for (let i = 0; i < maxPages; i++) {
    const qs = `page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`;
    const r = await notion(env, `/blocks/${blockId}/children?${qs}`, "GET");
    if (!r.ok) return { ok: false, status: r.status, data: r.data, results };
    results.push(...(r.data.results || []));
    if (!r.data.has_more || !r.data.next_cursor) break;
    cursor = r.data.next_cursor;
  }
  return { ok: true, results };
}

// Read the hub, pick this week's subpage, and return ONLY the parsed plan. The
// page's raw text never leaves this function: parseWeek keeps the sections a
// board needs and drops the rest (reflections, running notes), so nothing private
// rides along in the response or the cache.
async function loadWeek(env, todayISO) {
  const hub = await listChildren(env, env.WEEK_HUB_PAGE_ID);
  if (!hub.ok) {
    // 404 is how Notion says "this integration was never given that page".
    if (hub.status === 404 || hub.status === 403) return { week: null, reason: "no_access" };
    return { error: "notion", status: hub.status, detail: hub.data };
  }
  const pages = hub.results.filter(b => b.type === "child_page").map(b => ({
    id: b.id,
    title: (b.child_page && b.child_page.title) || "",
    lastEdited: b.last_edited_time || null,
  }));
  const page = pickWeekPage(pages, todayISO);
  if (!page) return { week: null, reason: "no_week_page" };

  const body = await listChildren(env, page.id);
  if (!body.ok) return { error: "notion", status: body.status, detail: body.data };
  const rows = {};
  for (const table of body.results.filter(b => b.type === "table").slice(0, WEEK_MAX_TABLES)) {
    const r = await listChildren(env, table.id, 1);
    rows[table.id] = r.ok ? r.results : [];
  }
  const week = parseWeek(blocksToMarkdown(body.results, rows), {
    title: page.title, now: new Date(`${todayISO}T12:00:00`),
  });
  return {
    week: { ...week, url: `https://www.notion.so/${page.id.replace(/-/g, "")}`, lastEdited: page.lastEdited },
    fetchedAt: Date.now(),
  };
}

// Today's row: the newest row whose Date is today, read and parsed into sections.
// "Nothing yet" (no row, or a row with no list items) is an answer, not an error.
async function loadToday(env, todayISO) {
  const q = await notion(env, `/databases/${env.TODAY_DB_ID}/query`, "POST", {
    filter: { property: "Date", date: { equals: todayISO } },
    sorts: [{ timestamp: "last_edited_time", direction: "descending" }],
    page_size: 1,
  });
  if (!q.ok) {
    if (q.status === 404 || q.status === 403) return { today: null, reason: "no_access" };
    return { error: "notion", status: q.status, detail: q.data };
  }
  const page = (q.data.results || [])[0];
  if (!page) return { today: null, reason: "no_today" };
  const body = await listChildren(env, page.id);
  if (!body.ok) return { error: "notion", status: body.status, detail: body.data };
  const today = parseToday(blocksToMarkdown(body.results));
  if (isEmptyToday(today)) return { today: null, reason: "empty_today" };
  return {
    today: {
      ...today,
      date: todayISO,
      url: `https://www.notion.so/${page.id.replace(/-/g, "")}`,
      lastEdited: page.last_edited_time || null,
    },
    fetchedAt: Date.now(),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    const caller = await verifyCaller(request, env);
    if (!caller) return json(env, 401, { error: "unauthorized" });

    try {
      if (request.method === "POST" && url.pathname === "/ideas") {
        const body = await request.json().catch(() => ({}));
        const text = (body && body.text || "").trim();
        if (!text) return json(env, 400, { error: "text required" });
        if (!env.INCOMING_IDEAS_PAGE_ID) return json(env, 500, { error: "INCOMING_IDEAS_PAGE_ID not set" });
        const anchor = await findIdeasAnchor(env);
        const payload = {
          children: [{
            object: "block",
            type: "paragraph",
            paragraph: { rich_text: [{ type: "text", text: { content: text } }] },
          }],
        };
        if (anchor) payload.after = anchor; // land under "## Ideas", not after the processing log
        const r = await notion(env, `/blocks/${env.INCOMING_IDEAS_PAGE_ID}/children`, "PATCH", payload);
        return json(env, r.ok ? 200 : r.status, r.ok ? { ok: true } : { error: "notion", detail: r.data });
      }

      // #112 — the 💡 button's destination. Kept separate from /ideas rather than
      // rerouting it: /ideas is still the Notion path other callers use, and a
      // capture route that can fall back later wants its own shape.
      if (request.method === "POST" && url.pathname === "/capture") {
        const body = await request.json().catch(() => ({}));
        const text = (body && body.text || "").trim();
        if (!text) return json(env, 400, { error: "text required" });
        if (!env.SLACK_USER_TOKEN || !env.SLACK_CAPTURE_CHANNEL) {
          return json(env, 500, { error: "capture not configured" });
        }
        const r = await slackPost(env, text);
        // Surface Slack's own error string — "invalid_auth" and "not_in_channel"
        // are the two that actually happen, and they need different fixes.
        return json(env, r.ok ? 200 : 502,
          r.ok ? { ok: true, ts: r.data.ts } : { error: "slack", detail: r.data.error || r.data });
      }

      if (request.method === "GET" && url.pathname === "/links") {
        if (!env.FAVORITES_DB_ID) return json(env, 200, { links: [] });
        const query = env.FAVORITES_FILTER ? { filter: JSON.parse(env.FAVORITES_FILTER) } : {};
        const r = await notion(env, `/databases/${env.FAVORITES_DB_ID}/query`, "POST", query);
        if (!r.ok) return json(env, r.status, { error: "notion", detail: r.data });
        const links = (r.data.results || []).map(pageToLink).filter(Boolean);
        return json(env, 200, { links });
      }

      if (request.method === "GET" && url.pathname === "/projects") {
        // Unconfigured behaves like /links: an empty feed, not an error, so the tile
        // degrades quietly instead of showing a failure on every load.
        if (!env.PROJECTS_DB_ID) return json(env, 200, { projects: [] });
        const payload = await cachedProjects(async () => {
          const r = await notion(env, `/databases/${env.PROJECTS_DB_ID}/query`, "POST", {
            sorts: [{ property: "Last Worked", direction: "descending" }],
            page_size: PROJECTS_MAX,
          });
          if (!r.ok) return { error: "notion", status: r.status, detail: r.data };
          const projects = (r.data.results || []).map(pageToProject).filter(Boolean);
          return { projects: projects.slice(0, PROJECTS_MAX) };
        });
        if (payload.error) {
          return json(env, payload.status || 502, { error: payload.error, detail: payload.detail });
        }
        return json(env, 200, payload);
      }

      if (request.method === "GET" && url.pathname === "/week") {
        // Unconfigured or unshared is an answer, not an error: the tile says what
        // is missing instead of showing a failure on every load.
        if (!env.WEEK_HUB_PAGE_ID) return json(env, 200, { week: null, reason: "not_configured" });
        // The app sends its own local date — the Worker's clock is UTC, which is
        // already tomorrow for an evening on the US west coast.
        const today = toISODate(url.searchParams.get("today")) || toISODate(new Date());
        const payload = await cachedJSON(`${WEEK_CACHE_KEY}/${today}`, WEEK_CACHE_TTL,
          () => loadWeek(env, today),
          { bypass: url.searchParams.get("fresh") === "1", keep: d => !!d.week });
        if (payload.error) {
          return json(env, payload.status || 502, { error: payload.error, detail: payload.detail });
        }
        return json(env, 200, payload);
      }

      if (request.method === "GET" && url.pathname === "/today") {
        if (!env.TODAY_DB_ID) return json(env, 200, { today: null, reason: "not_configured" });
        // The app sends its own local date, as for /week: the Worker's clock is UTC.
        const today = toISODate(url.searchParams.get("today")) || toISODate(new Date());
        const payload = await cachedJSON(`${TODAY_CACHE_KEY}/${today}`, TODAY_CACHE_TTL,
          () => loadToday(env, today),
          { bypass: url.searchParams.get("fresh") === "1", keep: d => !!d.today });
        if (payload.error) {
          return json(env, payload.status || 502, { error: payload.error, detail: payload.detail });
        }
        return json(env, 200, payload);
      }

      return json(env, 404, { error: "not found" });
    } catch (e) {
      return json(env, 500, { error: String((e && e.message) || e) });
    }
  },
};
