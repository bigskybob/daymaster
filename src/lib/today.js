// Today's feed, on the client: fetched from the API Worker (GET /today), which
// reads the day's row in the "Daymaster Today" Notion database. A morning job
// writes that row; Daymaster only reads it.
//
// Kept in localStorage, NOT in the synced store, for the same reasons as the week
// (see week.js): it is a cache of a page that lives elsewhere, and the store's
// merge keeps only the top-level keys it knows. The ticks the tile makes are
// ordinary per-day tile data and sync as usual.
import { useEffect, useSyncExternalStore } from "react";
import { WORKER_URL } from "../config.js";
import { getToken } from "./token.js";
import { todayKey } from "./helpers.js";
import { isEmptyToday } from "./todayparse.js";

export const TODAY_KEY = "daymaster-today";

// What went wrong, in a form the tile can show: Notion's own error code and the
// start of its message, so a failure on the phone can be read off the screen.
export function errorReason(res, data = {}) {
  if (data.error === "unauthorized") return "unauthorized";
  const d = data.detail;
  if (data.error === "notion" && d && typeof d === "object" && d.code) {
    const msg = String(d.message || "").replace(/\s+/g, " ").slice(0, 120);
    return `Notion ${res.status} ${d.code}${msg ? `: ${msg}` : ""}`;
  }
  return data.error || String(res.status);
}

const STALE_MS = 30 * 60 * 1000;   // re-ask the Worker at most every half hour

const EMPTY = { today: null, day: "", fetchedAt: 0, status: "idle", reason: "" };
let state = { ...EMPTY };
let primed = false;
let inFlight = null;
const listeners = new Set();

function setState(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function readCache() {
  try {
    const raw = typeof localStorage !== "undefined" && localStorage.getItem(TODAY_KEY);
    const entry = raw ? JSON.parse(raw) : null;
    return entry && entry.today ? entry : null;
  } catch { return null; }
}

function writeCache(entry) {
  try { localStorage.setItem(TODAY_KEY, JSON.stringify(entry)); } catch {}
}

function prime() {
  if (primed) return;
  primed = true;
  const cached = readCache();
  if (cached) state = { ...state, today: cached.today, day: cached.day || "", fetchedAt: cached.fetchedAt || 0 };
}

const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
const snapshot = () => { prime(); return state; };

// Test seam.
export function resetTodayState() {
  state = { ...EMPTY };
  primed = false;
  inFlight = null;
}

// A cached feed only counts on the day it was written for: yesterday's list on
// this morning's board would read as today's.
export const feedIsForToday = s => !!(s && s.today && s.day === todayKey());

export async function refreshToday({ fresh = false } = {}) {
  prime();
  if (!WORKER_URL || !getToken()) return state;
  if (inFlight) return inFlight;
  setState({ status: "loading" });
  const day = todayKey();
  inFlight = (async () => {
    try {
      const qs = `today=${encodeURIComponent(day)}${fresh ? "&fresh=1" : ""}`;
      const res = await fetch(`${WORKER_URL}/today?${qs}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setState({ status: "error", reason: errorReason(res, data) });
      } else if (data.today && !isEmptyToday(data.today)) {
        const entry = { today: data.today, day, fetchedAt: data.fetchedAt || Date.now() };
        writeCache(entry);
        setState({ ...entry, status: "idle", reason: "" });
      } else {
        setState({ status: "idle", reason: data.reason || "no_today" });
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

// Hook: the shared feed state, refreshed once signed in, when the copy on hand
// is from another day, or when it is older than half an hour.
export function useToday(isAuthed) {
  const s = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (!isAuthed || !WORKER_URL) return;
    if (!feedIsForToday(s) || Date.now() - (s.fetchedAt || 0) > STALE_MS) refreshToday();
  }, [isAuthed]);
  return s;
}
