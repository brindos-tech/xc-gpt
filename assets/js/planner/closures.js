// What the closure NOTAMs mean for a field at a given time: closed, partly closed, or nothing known. Used by the map pins,
// the field sheet and the flight plan's legs. Pure. Labels and dates come from notams.js.
import { kindOf, noticesFor, overlapsWindow, runwayEnds } from "./notams.js";
import { isStale, ageHours, ageText } from "./data-age.js";
import { esc } from "./html.js";

const coversWindow = (n, from, to) => (!n.start || new Date(n.start) <= from) && (!n.end || new Date(n.end) >= to);
const endsOf = (rwy) => rwy.id.split("/").map((e) => e.replace(/^0/, ""));
/** The field's runways of at least 4,000 x 75 ft, where that is known. */
const usable = (field) => field?.runways ?? (field?.runway ? [field.runway] : []);

/**
 * @param {string} code
 * @param {object|null} file  the published NOTAM file
 * @param {object} [field]    for its runway list
 * @param {Date} from
 * @param {Date} [to]
 * @returns {{shut:Set<string>, level:"closed"|"partial"|null, why:string, items:{n:object, kind:string, matters:boolean}[]}}
 *   closed: shut for the whole window (the airport, or every runway a T-6 could use). partial: a usable runway is closed,
 *   there is no fuel, or the airport is closed for part of the window. shut: runway ends closed throughout. Restrictions are listed but do not set a level.
 */
export function closuresAt(code, file, field, from, to = from) {
  const runways = usable(field);
  const items = noticesFor(code, file)
    .filter((n) => overlapsWindow(n, from, to))
    .map((n) => {
      const kind = kindOf(n);
      const ends = kind.startsWith("Runway") ? runwayEnds(n.text) : [];
      // a runway shorter than the list's 4,000 ft is no loss; an id we cannot read, or a field with no list, might be
      const minor = kind === "Avgas unavailable" || (ends.length > 0 && runways.length > 0 && !runways.some((r) => endsOf(r).some((e) => ends.includes(e))));
      return { n, kind, ends, matters: !minor };
    });
  const shut = new Set(items.filter((x) => x.kind === "Runway closed" && coversWindow(x.n, from, to)).flatMap((x) => x.ends));
  let level = null;
  let why = "";
  if (items.some((x) => x.kind === "Airport closed" && coversWindow(x.n, from, to))) [level, why] = ["closed", "airport closed"];
  else if (runways.length && runways.every((r) => endsOf(r).every((e) => shut.has(e)))) [level, why] = ["closed", runways.length === 1 ? "its only 4,000 ft runway is closed" : "every 4,000 ft runway is closed"];
  else if (items.some((x) => x.matters && !x.kind.endsWith("restricted"))) {
    level = "partial";
    why = [...new Set(items.filter((x) => x.matters && !x.kind.endsWith("restricted")).map((x) => x.kind.toLowerCase()))].join(", ");
  }
  return { level, why, items, shut };
}

/** The part of a day worth judging a field by: 08:00 to 18:00 on this computer's clock, or what is left of it today. */
export function dayWindow(dateKey, now = new Date()) {
  const [y, m, d] = dateKey.split("-").map(Number);
  const from = new Date(y, m - 1, d, 8);
  const to = new Date(y, m - 1, d, 18);
  const today = now.getFullYear() === y && now.getMonth() === m - 1 && now.getDate() === d;
  if (!today || now <= from) return { from, to };
  return { from: now, to: now > to ? now : to };
}

const stampZ = (iso) => `${new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })} ${new Date(iso).toISOString().slice(11, 16)}Z`;
const untilText = (n) => (n.end ? `until ${stampZ(n.end)}` : "until further notice");
const shorten = (t, max = 150) => (t.length > max ? `${t.slice(0, max)}…` : t);

/**
 * Warnings for one leg: closures in force at the destination when it lands, and at the departure field when it takes off
 * (for a stop, only what was not already reported when the crew landed there).
 * @param {object} leg   a scheduleTrip() leg
 * @param {object} [prev] the leg before it
 * @param {(code:string)=>object} fieldFor
 */
export function closureFlags(leg, prev, file, fieldFor) {
  if (!file) return [];
  const out = [];
  const add = (code, c, when, known = new Set()) => {
    if (c.level === "closed") out.push({ level: "bad", text: `${code} closed at ${when}: ${c.why}` });
    for (const { n, kind, matters } of c.items) {
      if (known.has(n) || kind === "Avgas unavailable") continue;
      const text = `${code} ${kind.toLowerCase()} at ${when}: ${shorten(n.text)} (NOTAM ${n.number || "—"}, ${untilText(n)})${matters ? "" : ", not one of its 4,000 ft runways"}`;
      out.push({ level: matters && !kind.endsWith("restricted") ? "warn" : "info-muted", text });
    }
  };
  const before = prev ? new Set(closuresAt(leg.from, file, fieldFor(leg.from), prev.eta).items.map((x) => x.n)) : new Set();
  const atTakeoff = closuresAt(leg.from, file, fieldFor(leg.from), leg.dep);
  if (!prev || atTakeoff.level === "closed" || atTakeoff.items.some((x) => !before.has(x.n))) add(leg.from, atTakeoff, "takeoff", before);
  add(leg.to, closuresAt(leg.to, file, fieldFor(leg.to), leg.eta), "landing");
  return out;
}

/** The field sheet's closures block: everything in force now or coming up, or a plain statement that there is none (or no data). */
export function closuresHtml(f, file, now = new Date()) {
  const wrap = (body, cls = "") => `<div class="fp-closures ${cls}"><h5>Closures (NOTAM)</h5>${body}</div>`;
  if (!file) return wrap(`<div class="muted small">NOTAM data not loaded. Check NOTAMs before you go.</div>`);
  if (!file.checked?.includes(f.code)) return wrap(`<div class="muted small">This field is not checked. Check NOTAMs before you go.</div>`);
  const old = isStale("notams", file.builtAt, now);
  const asOf = `<div class="muted small">As of ${esc(stampZ(file.builtAt))}${old ? ` (<b>${esc(ageText(ageHours(file.builtAt, now)))} old</b>)` : ""}. Airport, runway and fuel only, updated about once a day. Check NOTAMs before you go.</div>`;
  const list = noticesFor(f.code, file).filter((n) => !n.end || new Date(n.end) >= now).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  if (!list.length) return wrap(`<div class="small">None found.</div>${asOf}`);
  const current = closuresAt(f.code, file, f, now);
  const rows = list.map((n) => {
    const kind = kindOf(n);
    const later = n.start && new Date(n.start) > now;
    return `<li><b class="${/closed|Fuel/.test(kind) ? "warn-text" : ""}">${esc(kind)}</b> <span class="muted">${later ? `from ${esc(stampZ(n.start))} ` : ""}${esc(untilText(n))}</span><div>${esc(n.text)}</div></li>`;
  }).join("");
  return wrap(`${current.level === "closed" ? `<div class="fp-flag bad">⚠ Closed now: ${esc(current.why)}</div>` : ""}<ul>${rows}</ul>${asOf}`, current.level || "");
}
