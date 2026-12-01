// Week-page parser — turns a weekly planning page (markdown-ish text) into the
// compact week object the board renders. Pure and dependency-free on purpose: the
// API Worker imports it to parse the Notion page server-side, and the app imports
// it to parse the same page pasted by hand, so both paths share one reading of it.
//
// It reads the page by its HEADINGS, not by position, and keeps only the sections
// a daily board needs. Everything else on the page (reflections, running notes,
// the personal inventory) is dropped here and never leaves the parser — which is
// what lets the Worker return a week without shipping the private page with it.
//
// Sections it knows, matched loosely so a reworded heading still lands:
//   Direction · …outcomes… · …scorecard… · Project focus… · …saying no… · …week map…

export const WEEK_VERSION = 1;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_PREFIXES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const pad = n => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const monthIdx = name => MONTHS.indexOf(String(name || "").slice(0, 3).toLowerCase());

// Accepts a Date, a padded ISO date, or one of the app's unpadded Y-M-D day keys,
// and returns a padded ISO date ("2026-03-09") — comparable as a plain string.
export function toISODate(value) {
  if (value instanceof Date) return iso(value.getFullYear(), value.getMonth() + 1, value.getDate());
  const m = String(value || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? iso(+m[1], +m[2], +m[3]) : null;
}

// "Week of March 2 – March 8, 2026" → { start: "2026-03-02", end: "2026-03-08" }.
// Tolerates a hyphen or any dash, an omitted second month ("March 2–8"), short
// month names and a missing year (falls back to `now`'s). A week that crosses New
// Year carries its year on the END date, so December's start is the year before.
export function parseWeekTitle(title, now = new Date()) {
  const m = String(title || "").match(
    /week of\s+([A-Za-z]+)\.?\s+(\d{1,2})\s*(?:-|–|—|to)\s*(?:([A-Za-z]+)\.?\s+)?(\d{1,2})(?:\s*,?\s*(\d{4}))?/i);
  if (!m) return null;
  const startMonth = monthIdx(m[1]);
  const endMonth = m[3] ? monthIdx(m[3]) : startMonth;
  if (startMonth < 0 || endMonth < 0) return null;
  const endYear = m[5] ? +m[5] : now.getFullYear();
  const startYear = startMonth > endMonth ? endYear - 1 : endYear;
  return { start: iso(startYear, startMonth + 1, +m[2]), end: iso(endYear, endMonth + 1, +m[4]) };
}

// ── line helpers ──────────────────────────────────────────────────────────────

const stripMd = s => String(s || "")
  .replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1")
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")       // [label](url) → label
  .replace(/<[^>]+>/g, " ")                        // stray inline tags / mentions
  .replace(/\s+/g, " ").trim();

const SECTIONS = [
  ["direction", /^direction\b/i],
  ["outcomes",  /\boutcomes?\b/i],
  ["scorecard", /\bscorecard\b/i],
  ["focus",     /\bproject focus\b|\bfocus\b.*\ballocation\b|^focus\b/i],
  ["no",        /\bsaying no\b|\bsay no\b|\bnot doing\b/i],
  ["map",       /\bweek map\b|\bflexible week\b/i],
];

const sectionOf = text => {
  for (const [key, re] of SECTIONS) if (re.test(text)) return key;
  return null;
};

const BULLET = /^\s*(?:[-*•◦▪]|\d+[.)])\s+/;
const isTableRow = line => line.includes("|") || line.includes("\t");
const isSeparatorRow = cells => cells.every(c => /^:?-{2,}:?$/.test(c) || c === "");

const splitRow = line => {
  const raw = line.includes("|") ? line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|") : line.split("\t");
  return raw.map(stripMd);
};

// Table rows under a section → array of cell arrays, header first.
const tableRows = lines => lines.filter(isTableRow).map(splitRow).filter(c => c.length > 1 && !isSeparatorRow(c));

const colIndex = (header, re, fallback) => {
  const i = header.findIndex(h => re.test(h));
  return i >= 0 ? i : fallback;
};

// "Label: rest" split, only when the label is short enough to read as a title.
const splitLabel = (text, max = 70) => {
  const i = text.indexOf(":");
  if (i > 0 && i <= max && i < text.length - 1) return { title: text.slice(0, i).trim(), detail: text.slice(i + 1).trim() };
  return { title: text, detail: "" };
};

const DAY_LINE = /^((?:mon|tue|wed|thu|fri|sat|sun)[a-z]*|weekend|weekdays?)\s*(?::|—|–|-)\s*(.+)$/i;

// ── the parser ────────────────────────────────────────────────────────────────

export function parseWeek(text, { title = "", now = new Date() } = {}) {
  const lines = String(text || "").replace(/<br\s*\/?>/gi, "\n").split(/\r?\n/);

  // Bucket lines under the section their nearest heading names. A markdown heading
  // (#…) always closes the previous section; a bare line only opens one when it
  // names a section we know and is short enough to be a heading, which is what
  // lets a page pasted as plain text (no # marks) still parse.
  const buckets = {};
  let current = null;
  let foundTitle = title;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const hashed = line.match(/^#{1,6}\s+(.*)$/);
    const bare = !hashed && !BULLET.test(line) && !isTableRow(line) && line.length <= 70 ? stripMd(line) : null;
    const headingText = hashed ? stripMd(hashed[1]) : (bare && sectionOf(bare) && !/[.:]$/.test(bare) ? bare : null);
    if (headingText !== null) {
      if (!foundTitle && /week of/i.test(headingText)) foundTitle = headingText;
      current = sectionOf(headingText);
      if (current && !buckets[current]) buckets[current] = [];
      continue;
    }
    if (!foundTitle && /^week of\b/i.test(stripMd(line))) { foundTitle = stripMd(line); continue; }
    if (current) buckets[current].push(line);
  }

  const bullets = key => {
    const all = buckets[key] || [];
    const marked = all.filter(l => BULLET.test(l)).map(l => stripMd(l.replace(BULLET, "")));
    // A pasted page may have lost its bullet marks; fall back to plain lines.
    return (marked.length ? marked : all.filter(l => !isTableRow(l)).map(stripMd)).filter(Boolean);
  };

  const direction = (buckets.direction || [])
    .filter(l => !BULLET.test(l) && !isTableRow(l)).map(stripMd).filter(Boolean).join(" ");

  const outcomes = bullets("outcomes").map(t => splitLabel(t));

  let practices = [];
  const scoreRows = tableRows(buckets.scorecard || []);
  if (scoreRows.length > 1) {
    const header = scoreRows[0];
    const nameCol = colIndex(header, /practice|habit|item|measure/i, 0);
    const targetCol = colIndex(header, /target|goal/i, 1);
    const groupCol = colIndex(header, /group|block|area|when/i, -1);
    practices = scoreRows.slice(1)
      .map(r => ({
        name: r[nameCol] || "",
        target: r[targetCol] || "",
        ...(groupCol >= 0 && r[groupCol] ? { group: r[groupCol] } : {}),
      }))
      .filter(p => p.name);
  }

  let focus = [];
  const focusRows = tableRows(buckets.focus || []);
  if (focusRows.length > 1) {
    focus = focusRows.slice(1).map(r => ({ mode: r[0] || "", text: r.slice(1).filter(Boolean).join(" · ") }));
  } else {
    focus = bullets("focus").map(t => { const s = splitLabel(t, 20); return { mode: s.title, text: s.detail }; });
  }
  focus = focus.filter(f => f.mode && f.text);

  const map = [];
  for (const line of buckets.map || []) {
    const m = stripMd(line.replace(BULLET, "")).match(DAY_LINE);
    if (m) map.push({ label: m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase(), text: m[2].trim() });
  }

  const statusMatch = String(text || "").match(/planning status\s*:\s*\**\s*([A-Za-z]+)/i);
  const range = parseWeekTitle(foundTitle, now);

  return {
    v: WEEK_VERSION,
    title: foundTitle || "",
    start: range ? range.start : null,
    end: range ? range.end : null,
    status: statusMatch ? statusMatch[1] : "",
    direction,
    outcomes,
    focus,
    no: bullets("no"),
    map,
    practices,
  };
}

// True when the parse found nothing a board could show — the signal that the text
// wasn't a week page at all (or its headings were renamed past recognition).
export function isEmptyWeek(week) {
  if (!week) return true;
  return !week.direction && !(week.outcomes || []).length && !(week.focus || []).length
    && !(week.no || []).length && !(week.map || []).length && !(week.practices || []).length;
}

// Is `date` inside the week's Monday–Sunday range? null when the range is unknown
// (a pasted page with no "Week of …" line), so callers can stay quiet about it.
export function weekCoversDate(week, date = new Date()) {
  if (!week || !week.start || !week.end) return null;
  const d = toISODate(date);
  return d >= week.start && d <= week.end;
}

// The week map's entry for one day: its own line when the map names the day,
// else "Weekend" on Sat/Sun or "Weekdays" Mon–Fri. null when the map says nothing.
export function todayLine(week, date = new Date()) {
  const map = (week && week.map) || [];
  const idx = date.getDay();
  const own = map.find(e => e.label.toLowerCase().startsWith(DAY_PREFIXES[idx]));
  if (own) return own;
  const shared = idx === 0 || idx === 6 ? /^weekend/i : /^weekday/i;
  return map.find(e => shared.test(e.label)) || null;
}
