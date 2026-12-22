// What a crew meets at the end of a leg: the surface wind across the best open runway, and where else to go when the
// destination looks poor. Pure; one calculation shared by the flight plan and the crew card.
import { greatCircleNm } from "../geo.js";
import { closuresAt } from "./closures.js";
import { alternateCheck } from "./ceiling-timeline.js";
import { flightCategory, CAT_NAMES } from "./wx-model.js";
import { isPCoded } from "./fields.js";

const rad = (d) => (d * Math.PI) / 180;
const CALM_KT = 3;
export const ALTERNATE_MAX_NM = 150;
const ALTERNATE_COUNT = 3;

/**
 * The runway end to land on: into the wind, least crosswind, not closed; the longer one when equal.
 * @param {{id:string, len:number, hdg?:number}[]} runways `hdg`: true heading of the first-named end
 * @param {{wd:number, ws:number, wg?:number|null}} wind  degrees true it blows from, knots, gust
 * @param {Set<string>} [shut] closed runway ends without leading zeros
 * @returns {{end:string, cross:number, gust:number}|null} crosswind in whole knots, steady and in the gusts
 */
export function bestRunway(runways, wind, shut = new Set()) {
  let best = null;
  for (const r of runways || []) {
    if (!Number.isFinite(r.hdg)) continue;
    const ends = r.id.split("/");
    ends.forEach((end, i) => {
      if (shut.has(end.replace(/^0/, ""))) return;
      const off = rad(wind.wd - (r.hdg + i * 180));
      if (Math.cos(off) < -1e-9) return; // a tailwind: the other end is the one to use
      const x = Math.abs(Math.sin(off));
      const c = { end, x, len: r.len, cross: Math.round(wind.ws * x), gust: Math.round(Math.max(wind.ws, wind.wg || 0) * x) };
      if (!best || c.x < best.x - 1e-6 || (Math.abs(c.x - best.x) <= 1e-6 && c.len > best.len)) best = c;
    });
  }
  return best && { end: best.end, cross: best.cross, gust: best.gust };
}

/** "200/18G27", "calm": direction in degrees true, as in a forecast. The gust is shown when it adds 5 kt or more. */
export function windCode(f) {
  if (!Number.isFinite(f?.ws) || !Number.isFinite(f?.wd)) return "";
  if (f.ws < CALM_KT) return "calm";
  const two = (n) => String(n).padStart(2, "0");
  return `${String(Math.round(f.wd / 10) * 10 || 360).padStart(3, "0")}/${two(f.ws)}${f.wg >= f.ws + 5 ? `G${two(f.wg)}` : ""}`;
}

/** Rain or snow forecast at that time or in the two hours before (each 3-hourly value already spans an hour either side). */
export const wetAt = (forecastAt, code, at) => [0, 1, 2].some((h) => (forecastAt(code, new Date(at.getTime() - h * 3600000))?.prec ?? 0) >= 1);

/** Surface wind, crosswind and the limit that applies at a field at a time, or null without a wind forecast. */
function surfaceAt(code, field, at, { forecastAt, file, limitKts, wetLimitKts }) {
  const f = forecastAt?.(code, at);
  const text = windCode(f);
  if (!text) return null;
  const runway = text === "calm" ? null : bestRunway(field?.runways, f, closuresAt(code, file, field, at).shut);
  const wet = wetAt(forecastAt, code, at);
  const limit = wet ? wetLimitKts ?? limitKts : limitKts;
  const worst = runway ? Math.max(runway.cross, runway.gust) : 0;
  return { text, runway, worst, wet, limit, over: Boolean(runway) && worst >= limit };
}

/**
 * @param {{to:string, eta:Date}} leg
 * @param {{forecastAt:Function, file:object|null, fieldFor:(code:string)=>object, fields:object[], pCodedOnly?:boolean, limitKts:number, wetLimitKts?:number, tas:number}} ctx
 * @returns {{wind:object|null, tooMuch:boolean, alt:object|null, alternates:object[]|null}}
 *   alt: why the forecast calls for an alternate (ceiling-timeline.js); alternates: null when none is called for, else the
 *   nearest approved open fields forecast at 2,000 ft and 3 SM or better, with a crosswind inside the limit.
 */
export function landingInfo(leg, ctx) {
  const { forecastAt, file, fieldFor, fields, pCodedOnly, tas } = ctx;
  const dest = fieldFor(leg.to);
  const wind = surfaceAt(leg.to, dest, leg.eta, ctx);
  const tooMuch = Boolean(wind?.over);
  const alt = forecastAt ? alternateCheck(forecastAt, leg.to, leg.eta) : null;
  const shut = closuresAt(leg.to, file, dest, leg.eta).level === "closed";
  if (!(tooMuch || alt || shut) || !Number.isFinite(dest?.lat)) return { wind, tooMuch, alt, alternates: null };
  const near = fields
    .filter((f) => f.code !== leg.to && f.hasPosition && f.land === "Approved" && (!pCodedOnly || isPCoded(f)))
    .map((f) => ({ f, nm: greatCircleNm(dest, f) }))
    .filter((x) => x.nm <= ALTERNATE_MAX_NM)
    .sort((a, b) => a.nm - b.nm);
  const alternates = [];
  for (const { f, nm } of near) {
    const at = new Date(leg.eta.getTime() + (nm / tas) * 3600000);
    const wx = forecastAt?.(f.code, at);
    if (!wx || alternateCheck(forecastAt, f.code, at) || closuresAt(f.code, file, f, at).level === "closed") continue;
    if (surfaceAt(f.code, f, at, ctx)?.over) continue;
    alternates.push({ code: f.code, nm: Math.round(nm), cat: CAT_NAMES[flightCategory(wx.ceil, wx.vis)], fuel: f.fuel === "Approved" ? "" : f.fuel === "Not Approved" ? "no fuel" : "fuel: see comments" });
    if (alternates.length === ALTERNATE_COUNT) break;
  }
  return { wind, tooMuch, alt, alternates };
}

/** "200/18G27, 9 kt crosswind on 17R (13 in gusts)" */
export function windLine(w) {
  const wet = w.wet ? ", runway likely wet" : "";
  if (!w.runway) return w.text + wet;
  const { end, cross, gust } = w.runway;
  return `${w.text}, ${cross} kt crosswind on ${end}${gust > cross ? ` (${gust} in gusts)` : ""}${wet}`;
}
export const crosswindWarning = (code, w) => `Crosswind at ${code}: ${w.worst} kt on the best open runway (${w.runway.end}), limit ${w.limit} kt${w.wet ? " on a wet runway" : ""}, wind ${w.text}`;
export const alternateText = (a) => `${a.code} ${a.nm} nm, ${a.cat}${a.fuel ? `, ${a.fuel}` : ""}`;
export const NO_ALTERNATE = `No approved field within ${ALTERNATE_MAX_NM} nm is forecast better`;
