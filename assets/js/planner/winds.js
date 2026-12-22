// Winds aloft along a leg: flight time and the headwind it amounts to. Pure; the wind itself comes from wx-controller.windAt.
import { greatCircleNm } from "../geo.js";

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** The point a fraction `f` of the way along the great circle from a to b. */
export function pointAlong(a, b, f) {
  const d = greatCircleNm(a, b) / 3440.065;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const [la1, lo1, la2, lo2] = [rad(a.lat), rad(a.lon), rad(b.lat), rad(b.lon)];
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
  const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
  const z = A * Math.sin(la1) + B * Math.sin(la2);
  return { lat: deg(Math.atan2(z, Math.hypot(x, y))), lon: deg(Math.atan2(y, x)) };
}

/** True course from a towards b, radians clockwise from north. */
export function courseRad(a, b) {
  const [la1, la2, dLo] = [rad(a.lat), rad(b.lat), rad(b.lon - a.lon)];
  return Math.atan2(Math.sin(dLo) * Math.cos(la2), Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLo));
}

/** Speed over the ground on a course, crabbing into the wind. u, v: where the air is moving, knots east and north. */
export function groundSpeed(tas, course, { u, v }) {
  const along = u * Math.sin(course) + v * Math.cos(course);
  const across = u * Math.cos(course) - v * Math.sin(course);
  return Math.max(60, along + Math.sqrt(Math.max(0, tas * tas - across * across)));
}

/**
 * Fly the leg in pieces of about 60 nm, each with the wind there and then.
 * @param {(lat:number, lon:number, at:Date)=>({u:number,v:number}|null)} windAt
 * @returns {{mins:number, headKt:number, airNm:number}|null} headKt: knots lost to the wind (negative = gained);
 *   airNm: the still-air distance the same time would cover. null when there is no wind forecast for the leg.
 */
export function legWind({ from, to, dep, tas, windAt }) {
  const nm = greatCircleNm(from, to);
  if (!windAt || nm < 1) return null;
  const n = Math.max(1, Math.ceil(nm / 60));
  const mid = Array.from({ length: n }, (_, i) => pointAlong(from, to, (i + 0.5) / n));
  const wind = mid.map((p, i) => windAt(p.lat, p.lon, new Date(dep.getTime() + ((i + 0.5) / n) * (nm / tas) * 3600000)));
  if (!wind.some(Boolean)) return null;
  let mins = 0;
  mid.forEach((p, i) => {
    // a piece outside the forecast area (over the Gulf) takes the nearest piece that has a wind
    let w = wind[i];
    for (let k = 1; !w; k++) w = wind[i - k] || wind[i + k];
    mins += (nm / n / groundSpeed(tas, courseRad(p, to), w)) * 60;
  });
  return { mins, headKt: tas - nm / (mins / 60), airNm: (tas * mins) / 60 };
}

/** "38 kt headwind", "52 kt tailwind", "light winds aloft". */
export function windText(w) {
  const k = Math.round(Math.abs(w.headKt));
  return k < 5 ? "light winds aloft" : `${k} kt ${w.headKt > 0 ? "headwind" : "tailwind"}`;
}
