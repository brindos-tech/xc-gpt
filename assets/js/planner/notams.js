// Show-stopper NOTAMs for the crew card, the map, the field sheet and the flight plan (closures.js): closures that change whether a field
// is usable (airport or runway closed, fuel unavailable). The text is picked
// out of the NOTAM distribution feed by scripts/fetch-notams.js; this module is
// the shared pure part (classification, dates, what to print).
import { isStale, ageHours, ageText } from "./data-age.js";

const RWY = "[0-9]{1,2}[LRC]?(?:\\/[0-9]{1,2}[LRC]?)?";
const RWY_SUBJECT = new RegExp(`^(?:RWY|RUNWAY)\\s+(${RWY}(?:\\s*(?:AND|,)\\s*${RWY})*)\\s+(?:CLSD|CLOSED)\\b`);
// "DLY 0530-1130", "WED 1600-1700", "SUN MON 0600-1200", "DLY SS-SR": closed at those hours only
const SOME_HOURS = /\b(?:(?:DLY|DAILY|MON|TUE|WED|THU|FRI|SAT|SUN)\b[\s,-]*)+(?:\d{4}\s*-\s*\d{4}|SS\s*-\s*SR|SR\s*-\s*SS)/;
const normal = (text) => String(text || "").toUpperCase().replace(/\s+/g, " ").trim();
/** The text without a leading "!OKC 11/123 OKC ". */
const subjectOf = (text) => normal(text).replace(/^!\S+\s+\d{1,2}\/\d{1,5}\s+\S+\s+/, "");

/**
 * Still usable by a military trainer at some time, or with a call. What follows EXC is the exception, hours included:
 * "CLSD EXC AIR CARRIERS TUE 0530-1145" and "CLSD EXC MIL ACFT LGT OUT TRG OPS DLY SS-SR" are closed to us all day, while
 * "CLSD DLY 0530-1130", "CLSD EXC MIL ACFT" and "CLSD EXC 24HR PPR" are not. (A PPR for taxiing opens nothing.)
 */
const partlyOpen = (t) => {
  const [rule, ...rest] = t.split(/\bEXC\b/);
  const exception = rest.join(" ");
  const military = /\bMIL\b/.test(exception) && !SOME_HOURS.test(exception) && !/\bLGT OUT\b/.test(exception);
  return SOME_HOURS.test(rule) || military || (/\bPPR\b/.test(t) && !/^ ?(?:TAX|XNG|XING)/.test(exception));
};

/**
 * What kind of show-stopper this NOTAM text is, or null when it is not one (taxiway, lighting, approach and similar are
 * left out on purpose): "Airport closed", "Airport restricted", "Runway closed", "Runway restricted", "Fuel unavailable",
 * or "Avgas unavailable" (which a T-6, burning jet fuel, can ignore).
 */
export function showStopper(text) {
  const t = normal(text);
  if (!t) return null;
  const airport = /\b(?:AD AP|AIRPORT|AD|AERODROME) (?:CLSD|CLOSED)\b(.*)/.exec(t);
  if (airport) {
    // "CLSD TO NON SKED TRANSIENT GA ACFT", "CLSD TO COMMERCIAL AIR CARRIER DIVERTS": civil traffic only
    const civilOnly = /^ TO\b.*\b(?:GA|GENERAL AVIATION|AIR CARRIER|COMMERCIAL|CIV|CIVIL|CIVILIAN)\b/.test(airport[1]);
    return civilOnly || partlyOpen(airport[1]) ? "Airport restricted" : "Airport closed";
  }
  // The NOTAM must be ABOUT a runway ("RWY 17/35 CLSD", "RWY 09/27 CLSD EXC TAX ..."), so "TWY A BTN TWY C AND APCH END RWY 35 CLSD"
  // and "TWY N RUNUP PAD FOR RWY 27 CLSD" (taxiways) do not count, nor does a weight limit ("CLSD TO ACFT OVER 12500 LBS").
  const subject = subjectOf(t);
  const weightLimit = /\b(CLSD|CLOSED) TO (ACFT|AIRCRAFT)\b[^.]{0,30}\b(OVER|EXCEEDING|HEAVIER|WINGSPAN|WEIGHT|MORE THAN)\b/.test(subject);
  if (RWY_SUBJECT.test(subject) && !weightLimit) {
    return /\b(CLSD|CLOSED) TO\b/.test(subject) || partlyOpen(subject) ? "Runway restricted" : "Runway closed";
  }
  if (/\b(FUEL|AVGAS|100LL|JET ?A1?|JET FUEL)\b[^.]{0,40}\b(NOT AVBL|UNAVBL|NOT AVAILABLE|UNAVAILABLE|NA)\b|\bNO (FUEL|AVGAS|JET)/.test(t)) {
    return /\b(AVGAS|100LL)\b/.test(t) && !/\bJET\b/.test(t) ? "Avgas unavailable" : "Fuel unavailable";
  }
  return null;
}

/** The kind by today's rules: a published file may have been labelled by older ones. */
export const kindOf = (n) => showStopper(n.text) || n.kind;

/** Runway ends a runway NOTAM is about, without leading zeros: "RWY 08/26 AND 17L CLSD" -> ["8", "26", "17L"]. */
export function runwayEnds(text) {
  const m = RWY_SUBJECT.exec(subjectOf(text));
  return m ? m[1].match(/[0-9]{1,2}[LRC]?/g).map((e) => e.replace(/^0/, "")) : [];
}

/** NOTAM dates come as ISO strings, "YYYYMMDDHHMM" (NMS), "YYMMDDHHMM" or "PERM". null = no end / unknown. */
export function parseNotamDate(v) {
  if (v == null || v === "" || /^PERM/i.test(String(v))) return null;
  const s = String(v).replace(/EST$/i, "").trim();
  if (/^\d{12}$/.test(s)) return new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)), Number(s.slice(8, 10)), Number(s.slice(10, 12))));
  if (/^\d{10}$/.test(s)) return new Date(Date.UTC(2000 + Number(s.slice(0, 2)), Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)), Number(s.slice(6, 8)), Number(s.slice(8, 10))));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Show-stoppers only, cancellations dropped; dates become ISO strings. */
export const keepShowStoppers = (notams) =>
  notams
    .filter((n) => n && n.type !== "C")
    .map((n) => ({ ...n, kind: showStopper(n.text), start: parseNotamDate(n.start)?.toISOString() || null, end: parseNotamDate(n.end)?.toISOString() || null }))
    .filter((n) => n.kind);

/** Does the NOTAM's period overlap [from, to]? No start means already in force; no end means until further notice. */
export function overlapsWindow(n, from, to) {
  const start = n.start ? new Date(n.start) : null;
  const end = n.end ? new Date(n.end) : null;
  return (!start || start <= to) && (!end || end >= from);
}

/** A field's notices, each once (the service sometimes issues the same text twice). */
export function noticesFor(code, file) {
  const seen = new Set();
  return (file?.fields?.[code] || []).filter((n) => {
    const key = `${n.text}|${n.end}`;
    return seen.has(key) ? false : seen.add(key);
  });
}

const fmt = (iso) => (iso ? new Date(iso).toISOString().slice(5, 16).replace("T", " ") + "Z" : "");
const fmtDate = (d) => d.toISOString().slice(5, 16).replace("T", " ") + "Z";

/**
 * The crew card's NOTAM line for a field: every show-stopper that overlaps the
 * crew's stay (arrival to their next takeoff, so closures that begin later in
 * the stay count), "none found" when the field was checked and is clear, or a
 * "not checked" note.
 * @param {{builtAt:string, checked:string[], fields:Object<string,object[]>}|null} file
 * @param {Date} from arrival
 * @param {Date} to   the next takeoff (equal to `from` when there is none)
 */
export function notamLines(code, file, from, to = from, esc = (x) => x, now = new Date()) {
  if (!file) return `<span class="cc-muted">NOTAM data not loaded — check NOTAMs before you go</span>`;
  const stamp = new Date(file.builtAt).toISOString().slice(0, 16).replace("T", " ") + "Z";
  if (!file.checked?.includes(code)) return `<span class="cc-muted">not checked — check NOTAMs before you go</span>`;
  const stay = to > from ? `${fmtDate(from)} – ${fmtDate(to)}` : fmtDate(from);
  // a file that has stopped refreshing must not read as "all clear"
  const old = isStale("notams", file.builtAt, now) ? `NOTAM data is ${ageText(ageHours(file.builtAt, now))} old` : "";
  const list = noticesFor(code, file).filter((n) => overlapsWindow(n, from, to)).sort((a, b) => String(a.start).localeCompare(String(b.start)));
  if (!list.length) {
    if (old) return `<b>${old}</b> (as of ${stamp}): none found for your stay, ${stay}, but it may be out of date <span class="cc-muted">— check NOTAMs before you go</span>`;
    return `None found for your stay, ${stay} (as of ${stamp}) <span class="cc-muted">— closures only; check NOTAMs before you go</span>`;
  }
  const when = (n) => {
    const start = n.start ? new Date(n.start) : null;
    const end = n.end ? `until ${fmt(n.end)}` : "until further notice";
    if (start && start > from) return `<b>begins ${fmt(n.start)} — during your stay</b>, ${end}`;
    return `in force at arrival, ${end}`;
  };
  return (
    (old ? `<b>${old}</b> — these closures may have changed<br>` : "") +
    list.map((n) => `<b>${esc(kindOf(n))}</b>: ${esc(n.text.length > 220 ? `${n.text.slice(0, 220)}…` : n.text)}<br><span class="cc-muted">${esc(n.number || "")}</span> ${when(n)}`).join("<br>") +
    `<br><span class="cc-muted">stay ${stay} · as of ${stamp}</span>`
  );
}
