// The day's feed, as text → a compact object. Shared by the Worker (GET /today)
// and the tests, like weekparse.js.
//
// A morning job writes one page per day into the "Daymaster Today" database.
// The page is plain: a "## Heading" per section, each followed by a bulleted list.
// Anything that isn't a heading or a list item (a stray paragraph, a callout) is
// kept as a one-line note under the section it sits in, so nothing written is
// silently dropped.
//
//   { v, sections: [ { title, items: [ "text", … ] } ] }
//
// Nothing personal lives in this file or its tests: this repo is public.

export const TODAY_VERSION = 1;
const MAX_SECTIONS = 8;
const MAX_ITEMS = 12;
const MAX_LEN = 240;

const BULLET = /^\s*(?:[-*•◦▪]|\d+[.)]|\[[ xX]\])\s+/;
const clean = s => String(s || "")
  .replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1")
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
  .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const clip = s => (s.length > MAX_LEN ? s.slice(0, MAX_LEN - 1).trimEnd() + "\u2026" : s);

export function parseToday(text) {
  const sections = [];
  let current = null;
  for (const raw of String(text || "").replace(/<br\s*\/?>/gi, "\n").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      const title = clean(heading[1]);
      if (!title) continue;
      current = { title, items: [] };
      sections.push(current);
      continue;
    }
    const item = clip(clean(line.replace(BULLET, "").replace(/^\[[ xX]\]\s*/, "")));
    if (!item) continue;
    if (!current) { current = { title: "", items: [] }; sections.push(current); }
    if (current.items.length < MAX_ITEMS && !current.items.includes(item)) current.items.push(item);
  }
  return {
    v: TODAY_VERSION,
    sections: sections.filter(s => s.items.length).slice(0, MAX_SECTIONS),
  };
}

export const isEmptyToday = t => !t || !Array.isArray(t.sections) || t.sections.length === 0;
