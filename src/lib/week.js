// This week's plan, on the client: where it comes from, where it is kept, and
// the tally that goes back to the weekly review.
//
// The plan is read from the weekly planning page — live through the API Worker
// (GET /week) when that is connected, or pasted in by hand when it isn't. Both
// arrive as the same compact object (see weekparse.js).
//
// It is kept in localStorage, NOT in the synced store: it is a cache of a page
// that lives elsewhere, it is per-device by nature, and the store's merge keeps
// only the top-level keys it knows — a new one there would be dropped on the next
// sync. The ticks themselves are ordinary per-day tile data and sync as usual.
import { useEffect, useSyncExternalStore } from "react";
import { WORKER_URL } from "../config.js";
import { getToken } from "./token.js";
import { todayKey } from "./helpers.js";
import { parseWeek, isEmptyWeek, toISODate } from "./weekparse.js";

export const WEEK_KEY = "daymaster-week";
const STALE_MS = 30 * 60 * 1000;   // re-ask the Worker at most every half hour
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ── shared state (one copy, however many tiles are reading it) ────────────────

function readCache() {
  try {
    const raw = typeof localStorage !== "undefined" && localStorage.getItem(WEEK_KEY);
    const entry = raw ? JSON.parse(raw) : null;
    return entry && entry.week ? entry : null;
  } catch { return null; }
}

function writeCache(entry) {
  try { localStorage.setItem(WEEK_KEY, JSON.stringify(entry)); } catch {}
}

// { week, source: "notion" | "paste" | null, fetchedAt, status, reason }
//   status: idle | loading | error      reason: no_access | not_configured | …
let state = { week: null, source: null, fetchedAt: 0, status: "idle", reason: "" };
let primed = false;
let inFlight = null;
const listeners = new Set();

function setState(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function prime() {
  if (primed) return;
  primed = true;
  const cached = readCache();
  if (cached) state = { ...state, week: cached.week, source: cached.source || null, fetchedAt: cached.fetchedAt || 0 };
}

const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const snapshot = () => { prime(); return state; };

// Test seam: forget everything, including the in-memory copy of the cache.
export function resetWeekState() {
  state = { week: null, source: null, fetchedAt: 0, status: "idle", reason: "" };
  primed = false;
  inFlight = null;
}

// Ask the Worker for the week. Keeps whatever is already showing when the Worker
// has nothing to give (not connected, page not shared, offline) — a stale plan is
// more use on the board than an empty tile.
export async function refreshWeek({ fresh = false } = {}) {
  prime();
  if (!WORKER_URL || !getToken()) return state;
  if (inFlight) return inFlight;
  setState({ status: "loading" });
  inFlight = (async () => {
    try {
      const qs = `today=${encodeURIComponent(todayKey())}${fresh ? "&fresh=1" : ""}`;
      const res = await fetch(`${WORKER_URL}/week?${qs}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setState({ status: "error", reason: data.error === "unauthorized" ? "unauthorized" : (data.error || String(res.status)) });
      } else if (data.week && !isEmptyWeek(data.week)) {
        const entry = { week: data.week, source: "notion", fetchedAt: data.fetchedAt || Date.now() };
        writeCache(entry);
        setState({ ...entry, status: "idle", reason: "" });
      } else {
        setState({ status: "idle", reason: data.reason || (data.week ? "empty_page" : "no_week_page") });
      }
    } catch {
      setState({ status: "error", reason: "offline" });
    } finally {
      inFlight = null;
    }
    return state;
  })();
  return inFlight;
}

// Take a week page pasted as text. Returns false (and changes nothing) when the
// text has none of the sections the board reads.
export function pasteWeek(text) {
  prime();
  const week = parseWeek(text);
  if (isEmptyWeek(week)) return false;
  const entry = { week, source: "paste", fetchedAt: Date.now() };
  writeCache(entry);
  setState({ ...entry, status: "idle", reason: "" });
  return true;
}

// Hook: the shared week state, refreshed from the Worker once signed in and
// whenever the copy on hand is older than half an hour.
export function useWeek(isAuthed) {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!isAuthed || !WORKER_URL) return;
    if (!s.week || Date.now() - (s.fetchedAt || 0) > STALE_MS) refreshWeek();
  }, [isAuthed]);
  return s;
}

// ── the week's ticks ──────────────────────────────────────────────────────────

const dayKey = d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

// The seven dates, Monday first, of the week containing `date`.
export function weekDates(date = new Date()) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

// One day's entry for a tile TYPE. Day data is keyed by tile id, but every write
// is stamped with `_type`, so the tally can find the practices ticks without
// knowing which board (or which id) they were made on.
const entriesOfType = (day, type) =>
  Object.values(day || {}).filter(v => v && typeof v === "object" && v._type === type);

// Count each practice's ticked days across the week containing `date`.
//   recorded[i] — did the practices tile get touched at all on day i? An untouched
//   day is UNKNOWN, not a zero, and the copy block says so.
export function tallyWeek(days = {}, practices = [], date = new Date()) {
  const dates = weekDates(date);
  const today = toISODate(date);
  const perDay = dates.map(d => {
    const entries = entriesOfType(days[dayKey(d)], "practices");
    const checks = Object.assign({}, ...entries.map(e => e.checks || {}));
    return { date: d, future: toISODate(d) > today, recorded: entries.length > 0, checks };
  });
  // Practices ticked this week but no longer on the scorecard still count — a row
  // renamed mid-week shouldn't erase the days already logged under its old name.
  const names = [...practices.map(p => p.name)];
  for (const day of perDay) for (const n of Object.keys(day.checks)) if (day.checks[n] && !names.includes(n)) names.push(n);
  const rows = names.map(name => {
    const on = perDay.filter(day => day.checks[name]).map(day => SHORT_DAYS[day.date.getDay()]);
    const p = practices.find(x => x.name === name);
    return { name, target: p ? p.target : "", count: on.length, days: on };
  });
  return {
    rows,
    notRecorded: perDay.filter(d => !d.future && !d.recorded).map(d => SHORT_DAYS[d.date.getDay()]),
    dates,
  };
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = d => `${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;

// The paste-block for the weekly review: every practice with its count and the
// days behind it, the days nothing was recorded, and each day's priorities and
// build. Dated evidence the review can copy into the scorecard as it stands.
export function weekCopyBlock({ week, days = {}, date = new Date() } = {}) {
  const tally = tallyWeek(days, (week && week.practices) || [], date);
  const first = tally.dates[0], last = tally.dates[6];
  const out = [`DAYMASTER WEEK · ${shortDate(first)} – ${shortDate(last)} · as of ${SHORT_DAYS[date.getDay()]} ${shortDate(date)}`, ""];

  if (tally.rows.length) {
    out.push("PRACTICES — days ticked (target)");
    for (const r of tally.rows) {
      out.push(`- ${r.name}: ${r.count}${r.target ? ` (target ${r.target})` : ""}${r.days.length ? ` — ${r.days.join(", ")}` : ""}`);
    }
    out.push(tally.notRecorded.length
      ? `Not recorded (unknown, not zero): ${tally.notRecorded.join(", ")}`
      : "Every day so far has a record.");
    out.push("");
  }

  const dayLines = [];
  for (const d of tally.dates) {
    const day = days[dayKey(d)];
    const pri = entriesOfType(day, "priorities").flatMap(e => e.priorities || []).filter(p => p && p.text && p.text.trim());
    const builds = entriesOfType(day, "planner").filter(e => e.build && e.build.trim());
    if (!pri.length && !builds.length) continue;
    dayLines.push(`${SHORT_DAYS[d.getDay()]} ${shortDate(d)}`);
    for (const p of pri) dayLines.push(`  ${p.done ? "[x]" : "[ ]"} ${p.text.trim()}`);
    for (const b of builds) {
      const steps = (b.steps || []).filter(s => s && s.text && s.text.trim());
      dayLines.push(`  Build: ${b.build.trim()}${steps.length ? ` (${steps.filter(s => s.done).length}/${steps.length} steps)` : ""}`);
    }
  }
  if (dayLines.length) out.push("BY DAY", ...dayLines, "");

  return out.join("\n").trimEnd() + "\n";
}
