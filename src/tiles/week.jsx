// The two tiles that put the weekly plan on the daily board.
//
//   TileWeek      — read-only: the week's direction and outcomes, today's line
//                   from the week map, project focus and the no-list. Also the
//                   home of "Copy my week", the tally that goes back to the review.
//   TilePractices — today's tick-list, one row per practice on the week's
//                   scorecard. Ticks are per-day data keyed by the practice's
//                   NAME, so a scorecard that changes next week can't re-label
//                   the days already logged.
//
// Neither tile carries any content of its own: everything shown comes from the
// week page (see lib/week.js). That is deliberate — this repo is public, and what
// someone is working on this week doesn't belong in its source.
import React, { useState } from "react";
import { CardShell } from "../ui.jsx";
import { DAYS } from "../lib/helpers.js";
import { workerConfigured } from "../lib/notion.js";
import { useWeek, refreshWeek, pasteWeek, weekCopyBlock } from "../lib/week.js";
import { todayLine, weekCoversDate } from "../lib/weekparse.js";

const h = React.createElement;

const label = { fontFamily:"var(--font-display)", fontSize:"8px", letterSpacing:"2px",
  textTransform:"uppercase", color:"var(--text-faint)", marginBottom:"5px" };
const smallBtn = { background:"var(--bg-hover)", border:"1px solid var(--border)", color:"var(--text-dim)",
  fontFamily:"var(--font-body)", fontSize:"10px", letterSpacing:"0.5px", padding:"5px 10px",
  borderRadius:"4px", cursor:"pointer" };
const note = { color:"var(--text-faint)", fontSize:"11px", lineHeight:1.5, fontStyle:"italic" };

// What to say when the Worker had no week to give. Empty string = stay quiet.
function reasonText(reason) {
  switch (reason) {
    case "no_access":      return "The weekly page isn't shared with Daymaster's Notion connection yet: in Notion open the weekly hub → ••• → Connections → add it.";
    case "not_configured": return "The API Worker hasn't been told which page is the weekly hub (WEEK_HUB_PAGE_ID).";
    case "no_week_page":   return "No “Week of …” page was found under the weekly hub.";
    case "empty_page":     return "The week page was found, but none of its headings matched (Direction, outcomes, scorecard, project focus, saying no, week map).";
    case "unauthorized":   return "Sign-in has expired — reconnect Drive to refresh the week.";
    default:               return "";
  }
}

// Whether the plan (direction, outcomes, focus, no-list) is unfolded. Per device,
// like the theme: on a phone the tile would otherwise fill the first screen and
// push the day's own tiles below it, so narrow screens start folded to just
// today's line. Whatever you choose afterwards is remembered on that device.
const OPEN_KEY = "daymaster-week-open";
function planOpenDefault() {
  try {
    const saved = localStorage.getItem(OPEN_KEY);
    if (saved === "1" || saved === "0") return saved === "1";
  } catch {}
  return !(typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 768px)").matches);
}

function asOf(source, fetchedAt) {
  if (!fetchedAt) return "";
  const d = new Date(fetchedAt);
  const sameDay = d.toDateString() === new Date().toDateString();
  const when = sameDay
    ? d.toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })
    : d.toLocaleDateString([], { month:"short", day:"numeric" });
  return `${source === "paste" ? "Pasted" : "From Notion"} · ${when}`;
}

export function TileWeek({ config, editMode, onRemove, onConfig, isAuthed, days }) {
  const { week, source, fetchedAt, status, reason } = useWeek(isAuthed);
  const [pasting, setPasting] = useState(false);
  const [draft, setDraft] = useState("");
  const [pasteError, setPasteError] = useState(false);
  const [copied, setCopied] = useState(null);   // null | "ok" | the block itself (clipboard unavailable)
  const [open, setOpen] = useState(planOpenDefault);
  const toggleOpen = () => setOpen(o => {
    try { localStorage.setItem(OPEN_KEY, o ? "0" : "1"); } catch {}
    return !o;
  });
  const accent = config.accent || "#6a9a7a";
  const now = new Date();

  const copyWeek = async () => {
    const block = weekCopyBlock({ week, days, date: new Date() });
    try {
      await navigator.clipboard.writeText(block);
      setCopied("ok");
      setTimeout(() => setCopied(null), 2500);
    } catch {
      // No clipboard permission (or an insecure context): show the block so it
      // can be selected and copied by hand instead of failing silently.
      setCopied(block);
    }
  };

  const usePaste = () => {
    if (pasteWeek(draft)) { setPasting(false); setDraft(""); setPasteError(false); }
    else setPasteError(true);
  };

  const pasteBox = pasting && h("div", { style:{marginTop:"10px"} },
    h("textarea", { value:draft, onChange:e => { setDraft(e.target.value); setPasteError(false); },
      placeholder:"Paste the week page here — the whole thing is fine; only the plan sections are kept.",
      style:{width:"100%",minHeight:"90px",maxHeight:"220px",overflow:"auto",background:"var(--bg)",
        border:"1px solid var(--border)",borderRadius:"4px",color:"var(--text)",fontSize:"11px",
        padding:"7px 8px",lineHeight:1.5,fieldSizing:"fixed"} }),
    pasteError && h("div", { style:{color:"#c97a7a",fontSize:"10px",marginTop:"5px"} },
      "Couldn't find a week plan in that text. It needs headings like Direction, outcomes, saying no or week map."),
    h("div", { style:{display:"flex",gap:"6px",marginTop:"6px"} },
      h("button", { onClick:usePaste, disabled:!draft.trim(), style:{...smallBtn, color:accent} }, "Use this"),
      h("button", { onClick:() => { setPasting(false); setPasteError(false); }, style:smallBtn }, "Cancel")));

  const why = reasonText(reason) || (status === "error" && reason ? `Couldn't load the week (${reason}).` : "");

  // ── nothing to show yet ──
  if (!week) {
    return h(CardShell, { title:config.title || "This Week", accent, editMode, onRemove, onConfig },
      h("div", { style:note },
        status === "loading" ? "Fetching this week's plan…"
          : why || "This week's plan shows here: direction and outcomes, today's line, project focus and what you're saying no to."),
      !pasting && h("div", { style:{display:"flex",gap:"6px",marginTop:"10px",flexWrap:"wrap"} },
        h("button", { onClick:() => setPasting(true), style:smallBtn }, "Paste week page"),
        workerConfigured() && isAuthed && h("button", { onClick:() => refreshWeek({ fresh:true }), style:smallBtn }, "↻ Try Notion")),
      pasteBox);
  }

  const today = todayLine(week, now);
  const covers = weekCoversDate(week, now);
  const title = [config.title || "This Week", week.status].filter(Boolean).join(" · ");

  return h(CardShell, { title, accent, editMode, onRemove, onConfig },
    covers === false && h("div", { style:{...note, marginBottom:"9px", padding:"5px 8px",
        background:"var(--accent-dim)", borderRadius:"3px", fontStyle:"normal", color:"var(--text-dim)"} },
      `${week.title || "An earlier week"} — this week's page isn't written yet.`),

    today && h("div", { style:{marginBottom:"12px",padding:"8px 10px",borderLeft:`2px solid ${accent}`,background:"var(--bg-hover)",borderRadius:"0 4px 4px 0"} },
      h("div", { style:{...label, color:accent, marginBottom:"3px"} },
        `Today · ${/^week/i.test(today.label) ? DAYS[now.getDay()] : today.label}`),
      h("div", { style:{fontSize:"12px",lineHeight:1.55,color:"var(--text)"} }, today.text)),

    h("button", { onClick:toggleOpen, "aria-expanded":open,
      style:{display:"block",width:"100%",textAlign:"left",background:"transparent",border:"none",padding:"0 0 9px",
        cursor:"pointer",fontFamily:"var(--font-display)",fontSize:"8px",letterSpacing:"2px",
        textTransform:"uppercase",color:"var(--text-faint)"} },
      `${open ? "▾" : "▸"} The plan${open ? "" : ` · ${week.outcomes.length} outcome${week.outcomes.length === 1 ? "" : "s"}`}`),

    open && week.direction && h("div", { style:{fontSize:"11px",lineHeight:1.55,color:"var(--text-dim)",marginBottom:"11px"} }, week.direction),

    open && week.outcomes.length > 0 && h("div", { style:{marginBottom:"11px"} },
      h("div", { style:label }, "Outcomes"),
      week.outcomes.map((o, i) => o.detail
        ? h("details", { key:i, style:{marginBottom:"3px"} },
            h("summary", { style:{cursor:"pointer",fontSize:"12px",lineHeight:1.5,color:"var(--text)"} }, o.title),
            h("div", { style:{fontSize:"11px",lineHeight:1.55,color:"var(--text-dim)",padding:"3px 0 5px 14px"} }, o.detail))
        : h("div", { key:i, style:{fontSize:"12px",lineHeight:1.5,color:"var(--text)",marginBottom:"3px",paddingLeft:"14px"} }, o.title))),

    open && week.focus.length > 0 && h("div", { style:{marginBottom:"11px"} },
      h("div", { style:label }, "Focus"),
      week.focus.map((f, i) => h("div", { key:i, style:{display:"flex",gap:"8px",fontSize:"11px",lineHeight:1.5,marginBottom:"3px"} },
        h("span", { style:{flexShrink:0,width:"58px",color:accent,letterSpacing:"0.5px"} }, f.mode),
        h("span", { style:{color:"var(--text-dim)"} }, f.text)))),

    open && week.no.length > 0 && h("div", { style:{marginBottom:"11px"} },
      h("div", { style:label }, "Saying no to"),
      week.no.map((n, i) => h("div", { key:i, style:{display:"flex",gap:"7px",fontSize:"11px",lineHeight:1.5,color:"var(--text-dim)",marginBottom:"3px"} },
        h("span", { style:{flexShrink:0,color:"#a04040"} }, "✕"), h("span", null, n)))),

    h("div", { style:{display:"flex",alignItems:"center",gap:"6px",flexWrap:"wrap",paddingTop:"9px",borderTop:"1px solid var(--border-dim)"} },
      h("button", { onClick:copyWeek, title:"Copy this week's ticks, priorities and builds for the weekly review",
        style:{...smallBtn, color:accent, borderColor:accent} }, copied === "ok" ? "Copied ✓" : "Copy my week"),
      week.url && h("a", { href:week.url, target:"_blank", rel:"noopener noreferrer",
        style:{...smallBtn, textDecoration:"none"} }, "Week page ↗"),
      workerConfigured() && isAuthed && h("button", { onClick:() => refreshWeek({ fresh:true }),
        title:"Re-read the week page from Notion", style:smallBtn }, status === "loading" ? "…" : "↻"),
      !pasting && h("button", { onClick:() => setPasting(true), title:"Replace with a pasted week page", style:smallBtn }, "Paste"),
      h("span", { style:{marginLeft:"auto",fontSize:"9px",color:"var(--text-xfaint)",letterSpacing:"0.5px"} }, asOf(source, fetchedAt))),

    why && h("div", { style:{...note, marginTop:"8px"} }, why),
    typeof copied === "string" && copied !== "ok" && h("textarea", { readOnly:true, value:copied,
      onFocus:e => e.target.select(),
      style:{width:"100%",marginTop:"8px",minHeight:"120px",maxHeight:"240px",overflow:"auto",background:"var(--bg)",
        border:"1px solid var(--border)",borderRadius:"4px",color:"var(--text-dim)",fontSize:"10px",
        padding:"7px 8px",lineHeight:1.5,fieldSizing:"fixed"} }),
    pasteBox);
}

export function TilePractices({ config, data = {}, onChange, editMode, onRemove, onConfig, isAuthed }) {
  const { week } = useWeek(isAuthed);
  const accent = config.accent || "#6a9a7a";
  const practices = (week && week.practices) || [];
  const checks = data.checks || {};

  if (practices.length === 0) {
    return h(CardShell, { title:config.title || "Practices", accent, editMode, onRemove, onConfig },
      h("div", { style:note }, "Today's tick-list comes from the scorecard on this week's page. It appears here once the week is loaded."));
  }

  // Keep the scorecard's own order; a Group column, when the page has one, splits
  // the list under sub-headings in the order the groups first appear.
  const groups = [];
  for (const p of practices) {
    const name = p.group || "";
    let g = groups.find(x => x.name === name);
    if (!g) { g = { name, items: [] }; groups.push(g); }
    g.items.push(p);
  }
  const done = practices.filter(p => checks[p.name]).length;

  return h(CardShell, { title:`${config.title || "Practices"} · ${done}/${practices.length}`, accent, editMode, onRemove, onConfig },
    groups.map((g, gi) => h("div", { key:gi, style:{marginBottom: gi < groups.length - 1 ? "9px" : 0} },
      g.name && h("div", { style:label }, g.name),
      g.items.map(p => {
        const on = !!checks[p.name];
        return h("label", { key:p.name,
          style:{display:"flex",alignItems:"flex-start",gap:"7px",cursor:"pointer",padding:"3px 0",fontSize:"12px",lineHeight:1.5,
            color: on ? "var(--text-muted)" : "var(--text-dim)"} },
          h("input", { type:"checkbox", checked:on,
            onChange:e => onChange({ ...data, checks: { ...checks, [p.name]: e.target.checked } }),
            style:{accentColor:"var(--accent)",width:"13px",height:"13px",marginTop:"3px",flexShrink:0,cursor:"pointer"} }),
          h("span", { style:{flex:1, ...(on ? {textDecoration:"line-through"} : {})} }, p.name),
          p.target && h("span", { title:"This week's target", style:{flexShrink:0,fontSize:"10px",color:"var(--text-muted)"} }, p.target));
      }))));
}
