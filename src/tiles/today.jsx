// The Today tile — the day's feed, written each morning into the "Daymaster
// Today" Notion database and read through the Worker (lib/today.js): what needs
// you, the day's plan, the counts, tonight. Each line can be ticked; ticks are
// per-day data keyed by the line's TEXT, so a feed rewritten mid-morning can't
// move a tick onto a different line.
//
// The tile carries no content of its own — this repo is public.
import React from "react";
import { CardShell } from "../ui.jsx";
import { workerConfigured } from "../lib/notion.js";
import { useToday, refreshToday, feedIsForToday } from "../lib/today.js";

const h = React.createElement;

const label = { fontFamily:"var(--font-display)", fontSize:"8px", letterSpacing:"2px",
  textTransform:"uppercase", color:"var(--text-faint)", marginBottom:"5px" };
const smallBtn = { background:"var(--bg-hover)", border:"1px solid var(--border)", color:"var(--text-dim)",
  fontFamily:"var(--font-body)", fontSize:"10px", letterSpacing:"0.5px", padding:"5px 10px",
  borderRadius:"4px", cursor:"pointer" };
const note = { color:"var(--text-faint)", fontSize:"11px", lineHeight:1.5, fontStyle:"italic" };

export function todayReasonText(reason) {
  switch (reason) {
    case "no_access":      return "The Daymaster Today database isn't shared with Daymaster's Notion connection yet: in Notion open it → ••• → Connections → add it.";
    case "not_configured": return "The API Worker hasn't been told which database holds the daily feed (TODAY_DB_ID).";
    case "no_today":       return "Nothing has been written for today yet. The feed is written each morning.";
    case "empty_today":    return "Today's page was found, but it has no list items under its headings.";
    case "unauthorized":   return "Sign-in has expired — reconnect Drive to refresh the feed.";
    case "offline":        return "Couldn't reach the feed just now.";
    default:               return "";
  }
}

function asOf(fetchedAt) {
  if (!fetchedAt) return "";
  return `From Notion · ${new Date(fetchedAt).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })}`;
}

export function TileToday({ config, data = {}, onChange, editMode, onRemove, onConfig, isAuthed }) {
  const s = useToday(isAuthed);
  const accent = config.accent || "#c8a96e";
  const title = config.title || "Today";
  const checks = data.checks || {};
  const live = feedIsForToday(s);
  const sections = live ? (s.today.sections || []) : [];
  const total = sections.reduce((n, sec) => n + sec.items.length, 0);
  const done = sections.reduce((n, sec) => n + sec.items.filter(t => checks[t]).length, 0);

  const footer = h("div", { style:{display:"flex",alignItems:"center",gap:"8px",marginTop:"9px",flexWrap:"wrap"} },
    h("button", { style:smallBtn, disabled:s.status === "loading", onClick:() => refreshToday({ fresh:true }) },
      s.status === "loading" ? "Refreshing…" : "Refresh"),
    live && s.today.url && h("a", { href:s.today.url, target:"_blank", rel:"noopener noreferrer",
      style:{...smallBtn, textDecoration:"none"} }, "Open in Notion"),
    live && h("span", { style:{fontSize:"10px",color:"var(--text-muted)"} }, asOf(s.fetchedAt)));

  if (!workerConfigured()) {
    return h(CardShell, { title, accent, editMode, onRemove, onConfig },
      h("div", { style:note }, "The daily feed needs the API Worker, which isn't connected in this build."));
  }
  if (!live) {
    const why = todayReasonText(s.reason)
      || (s.status === "error" && s.reason ? `Couldn't load today's feed (${s.reason}). Try Refresh.` : "")
      || (isAuthed ? "Loading today's feed…" : "Connect Drive to load today's feed.");
    return h(CardShell, { title, accent, editMode, onRemove, onConfig },
      h("div", { style:note }, why), isAuthed && footer);
  }

  return h(CardShell, { title:`${title} · ${done}/${total}`, accent, editMode, onRemove, onConfig },
    sections.map((sec, si) => h("div", { key:si, style:{marginBottom: si < sections.length - 1 ? "9px" : 0} },
      sec.title && h("div", { style:label }, sec.title),
      sec.items.map(text => {
        const on = !!checks[text];
        return h("label", { key:text,
          style:{display:"flex",alignItems:"flex-start",gap:"7px",cursor:"pointer",padding:"3px 0",fontSize:"12px",lineHeight:1.5,
            color: on ? "var(--text-muted)" : "var(--text-dim)"} },
          h("input", { type:"checkbox", checked:on,
            onChange:e => onChange({ ...data, checks: { ...checks, [text]: e.target.checked } }),
            style:{accentColor:"var(--accent)",width:"13px",height:"13px",marginTop:"3px",flexShrink:0,cursor:"pointer"} }),
          h("span", { style:{flex:1, ...(on ? {textDecoration:"line-through"} : {})} }, text));
      }))),
    footer);
}
