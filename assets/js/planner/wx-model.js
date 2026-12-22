// Weather model for the planner: turns Open-Meteo pressure-level forecasts
// into the handful of planning quantities we draw (icing, ceiling, flight
// category, precip, thunder). Dependency-free ES module shared by the Node
// build (scripts/fetch-wx.js) and the browser. These are MODEL-DERIVED
// estimates from a coarse grid and ~1,500 ft vertical spacing — a planning
// aid, never a weather brief.
import { greatCircleNm } from "../geo.js";

export const LEVELS_HPA = [1000, 950, 900, 850, 800, 700, 600, 500, 400];
export const M_TO_FT = 3.28084;
export const NO_CEILING = 255;
export const LOW_ICE_TOP_FT = 10000;
export const HIGH_ICE_TOP_FT = 25000;
export const CAT_NAMES = ["VFR", "MVFR", "IFR", "LIFR"];
export const CAT_COLORS = ["#3ddc97", "#5b8def", "#e65a5a", "#ff7ac6"];
const FREEZING_PRECIP_CODES = new Set([56, 57, 66, 67]);

// Winds aloft for the flight plan: one level, 400 hPa, about 24,000 ft, where a T-6 cruises on a longer leg.
export const WIND_HPA = 400;
export const WIND_FT = 24000;

/** Hourly variable names every location is asked for. */
export function hourlyVariables() {
  const v = ["temperature_2m", "relative_humidity_2m", "visibility", "precipitation", "weather_code", "cape"];
  for (const p of LEVELS_HPA) v.push(`temperature_${p}hPa`, `cloud_cover_${p}hPa`, `geopotential_height_${p}hPa`);
  return v;
}

/** For a field, with the surface wind its runways see. */
export const fieldVariables = () => [...hourlyVariables(), "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m"];

/** ... and for a grid cell: the same without the surface temperature (only a field's sheet shows it), plus the cruise wind. */
export const gridVariables = () => [...hourlyVariables().filter((v) => v !== "temperature_2m"), `wind_speed_${WIND_HPA}hPa`, `wind_direction_${WIND_HPA}hPa`];

/** Cruise wind per step as whole knots moving east (wu) and north (wv), or null when the response has none. */
export function windSeries(loc, idxs) {
  const speed = loc.hourly?.[`wind_speed_${WIND_HPA}hPa`]; // requested in knots
  const from = loc.hourly?.[`wind_direction_${WIND_HPA}hPa`]; // degrees true, where it blows FROM
  if (!speed || !from || idxs.some((i) => speed[i] == null || from[i] == null)) return null;
  const part = (i, fn) => Math.round(-speed[i] * fn((from[i] * Math.PI) / 180)) || 0;
  return { wu: idxs.map((i) => part(i, Math.sin)), wv: idxs.map((i) => part(i, Math.cos)) };
}

/**
 * One time step at one point.
 * @param {{elevM:number, t2mC:number|null, rh2m:number|null, visM:number|null, precipMm:number|null,
 *          codes:number[], cape:number|null, levels:{tC:number|null, cc:number|null, gphM:number|null}[]}} i
 *   `levels` run from the lowest (highest pressure) up.
 * @returns {{lice:number, hice:number, ceil:number, vis:number, prec:number, thun:number, tF:number|null}}
 *   lice/hice 0 none · 1 possible · 2 likely; ceil in hundreds of ft AGL (255 = none below ~FL240);
 *   vis in tenths of a statute mile (max 100); prec in tenths of mm/h; thun 0/1/2; tF °F.
 */
export function deriveStep(i) {
  const elev = i.elevM ?? 0;
  let lice = 0;
  let hice = 0;
  let ceilFt = null;

  for (const lv of i.levels) {
    if (lv.gphM == null || lv.tC == null || lv.cc == null) continue;
    if (lv.gphM < elev + 30) continue; // level is underground
    const mslFt = lv.gphM * M_TO_FT;
    if (ceilFt == null && lv.cc >= 50) ceilFt = (lv.gphM - elev) * M_TO_FT;
    if (lv.tC <= 0 && lv.tC >= -20 && lv.cc >= 40) {
      const sev = lv.cc >= 80 && lv.tC <= -2 && lv.tC >= -15 ? 2 : 1;
      if (mslFt <= LOW_ICE_TOP_FT) lice = Math.max(lice, sev);
      else if (mslFt <= HIGH_ICE_TOP_FT) hice = Math.max(hice, sev);
    }
  }
  if ((i.codes || []).some((c) => FREEZING_PRECIP_CODES.has(c))) lice = 2;

  const visTenths = i.visM == null ? null : Math.min(100, Math.round((i.visM / 1609.34) * 10));
  // radiation fog the coarse levels can't see
  if (i.rh2m != null && i.rh2m >= 97 && i.visM != null && i.visM < 1600) ceilFt = Math.min(ceilFt ?? 1e9, 200);

  const prec = i.precipMm == null ? 0 : Math.min(255, Math.round(i.precipMm * 10));
  const tsCode = (i.codes || []).some((c) => c >= 95);
  const thun = tsCode || ((i.cape ?? 0) >= 1000 && (i.precipMm ?? 0) >= 0.2) ? 2 : (i.cape ?? 0) >= 500 && (i.precipMm ?? 0) > 0 ? 1 : 0;

  return {
    lice,
    hice,
    ceil: ceilFt == null ? NO_CEILING : Math.min(250, Math.max(1, Math.round(ceilFt / 100))),
    vis: visTenths == null ? 100 : visTenths,
    prec,
    thun,
    tF: i.t2mC == null ? null : Math.round((i.t2mC * 9) / 5 + 32),
  };
}

/** 0 VFR · 1 MVFR · 2 IFR · 3 LIFR from ceiling (hundreds ft, 255 = none) and visibility (tenths of SM). */
export function flightCategory(ceilHundreds, visTenths) {
  const ceil = ceilHundreds >= NO_CEILING ? Infinity : ceilHundreds * 100;
  const vis = visTenths / 10;
  if (ceil < 500 || vis < 1) return 3;
  if (ceil < 1000 || vis < 3) return 2;
  if (ceil <= 3000 || vis <= 5) return 1;
  return 0;
}

export const ICE_LABELS = ["none", "possible", "likely"];
export const THUN_LABELS = ["none", "possible", "likely"];
export function ceilingText(c) {
  return c >= NO_CEILING ? "none" : `${(c * 100).toLocaleString("en-US")} ft`;
}
export function visText(tenths) {
  return tenths >= 100 ? "10+ SM" : `${(tenths / 10).toFixed(tenths < 30 ? 1 : 0).replace(/\.0$/, "")} SM`;
}
export function precipText(tenthsMmH) {
  const mm = tenthsMmH / 10;
  return mm < 0.1 ? "none" : mm < 2.5 ? "light" : mm < 7.6 ? "moderate" : "heavy";
}

// ---- grid ----

/**
 * Regular lat/lon grid covering `rangeNm` around every origin. `cov[k]` is 1
 * for cells inside some origin's circle (only those are fetched); k = row *
 * nlon + col, row 0 = southernmost.
 */
export function makeGrid(origins, rangeNm, step = 1) {
  const pad = rangeNm / 60;
  const south = Math.min(...origins.map((o) => o.lat)) - pad;
  const north = Math.max(...origins.map((o) => o.lat)) + pad;
  const wide = (o) => pad / Math.max(0.2, Math.cos((o.lat * Math.PI) / 180));
  const west = Math.min(...origins.map((o) => o.lon - wide(o)));
  const east = Math.max(...origins.map((o) => o.lon + wide(o)));
  const lat0 = Math.floor(south / step) * step;
  const lon0 = Math.floor(west / step) * step;
  const nlat = Math.ceil((north - lat0) / step) + 1;
  const nlon = Math.ceil((east - lon0) / step) + 1;
  const cov = new Array(nlat * nlon).fill(0);
  for (let r = 0; r < nlat; r++) {
    for (let c = 0; c < nlon; c++) {
      const p = { lat: lat0 + r * step, lon: lon0 + c * step };
      if (origins.some((o) => greatCircleNm(o, p) <= rangeNm)) cov[r * nlon + c] = 1;
    }
  }
  return { lat0, lon0, step, nlat, nlon, cov };
}

// A coarse outline of the lower 48 (lon, lat), clockwise from the northwest.
// Only used to decide which 1-degree grid cells are worth fetching.
const CONUS_OUTLINE = [
  [-124.7, 48.4], [-123.3, 49.0], [-95.2, 49.0], [-94.6, 48.7], [-89.5, 48.0], [-84.8, 46.5], [-82.4, 45.3], [-82.5, 43.0], [-83.1, 42.0],
  [-79.0, 42.8], [-79.0, 43.3], [-76.5, 44.0], [-75.0, 44.9], [-71.5, 45.0], [-70.8, 45.4], [-70.0, 46.5], [-69.2, 47.4], [-68.0, 47.3], [-67.8, 45.7], [-67.0, 44.9],
  [-70.0, 43.7], [-70.7, 42.9], [-70.0, 41.7], [-71.5, 41.3], [-73.9, 40.6], [-74.0, 39.5], [-75.0, 38.4], [-75.9, 37.0], [-75.5, 35.2], [-77.0, 34.4], [-77.9, 33.8],
  [-79.0, 33.2], [-80.7, 32.0], [-81.4, 30.5], [-80.5, 28.5], [-80.0, 26.7], [-80.3, 25.2], [-81.1, 25.1], [-81.8, 26.5], [-82.7, 27.8], [-82.8, 29.1], [-84.0, 30.0],
  [-85.4, 29.7], [-86.5, 30.4], [-88.0, 30.3], [-89.4, 30.0], [-89.4, 29.0], [-90.5, 29.1], [-92.0, 29.5], [-93.8, 29.7], [-94.8, 29.2], [-96.4, 28.2], [-97.2, 27.5],
  [-97.2, 26.0], [-98.5, 26.1], [-99.5, 27.5], [-100.5, 28.7], [-101.4, 29.7], [-102.4, 29.8], [-103.2, 29.0], [-104.5, 29.7], [-105.8, 31.0], [-106.5, 31.8],
  [-108.2, 31.8], [-108.2, 31.3], [-111.0, 31.3], [-114.8, 32.5], [-117.1, 32.5], [-118.4, 33.8], [-120.6, 34.5], [-121.9, 36.6], [-122.5, 37.8], [-123.8, 39.4],
  [-124.4, 40.4], [-124.2, 42.0], [-124.5, 43.0], [-124.1, 46.2],
];

function inOutline(lon, lat, poly = CONUS_OUTLINE) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The lower 48 on a regular grid: a cell is fetched when its centre, or a point
 * half a cell away in any direction, lies inside the outline (so the coasts and
 * borders get a margin). Same shape as makeGrid().
 */
export function makeConusGrid(step = 1) {
  const lat0 = 24;
  const lon0 = -125;
  const nlat = Math.ceil((50 - lat0) / step) + 1;
  const nlon = Math.ceil((-66 - lon0) / step) + 1;
  const cov = new Array(nlat * nlon).fill(0);
  const h = step / 2;
  for (let r = 0; r < nlat; r++) {
    for (let c = 0; c < nlon; c++) {
      const lat = lat0 + r * step;
      const lon = lon0 + c * step;
      if ([[0, 0], [h, 0], [-h, 0], [0, h], [0, -h], [h, h], [-h, -h], [h, -h], [-h, h]].some(([dx, dy]) => inOutline(lon + dx, lat + dy))) cov[r * nlon + c] = 1;
    }
  }
  return { lat0, lon0, step, nlat, nlon, cov };
}

export const gridPoint = (g, k) => ({ lat: g.lat0 + Math.floor(k / g.nlon) * g.step, lon: g.lon0 + (k % g.nlon) * g.step });

/** Indices of the 3-hourly UTC steps (00,03,…,21Z) in an hourly `time` array. */
export function stepIndices(times) {
  const out = [];
  times.forEach((t, i) => {
    if (Number(t.slice(11, 13)) % 3 === 0) out.push(i);
  });
  return out;
}

const maxOver = (arr, a, b) => {
  let m = null;
  for (let j = Math.max(0, a); j <= Math.min((arr?.length ?? 0) - 1, b); j++) if (arr[j] != null && (m == null || arr[j] > m)) m = arr[j];
  return m;
};

/** Open-Meteo location object -> per-step arrays. */
export function deriveSeries(loc, idxs) {
  const h = loc.hourly || {};
  const out = { lice: [], hice: [], ceil: [], vis: [], prec: [], thun: [], tF: [] };
  for (const i of idxs) {
    const codes = [h.weather_code?.[i - 1], h.weather_code?.[i], h.weather_code?.[i + 1]].filter((c) => c != null);
    const s = deriveStep({
      elevM: loc.elevation ?? 0,
      t2mC: h.temperature_2m?.[i] ?? null,
      rh2m: h.relative_humidity_2m?.[i] ?? null,
      visM: h.visibility?.[i] ?? null,
      precipMm: maxOver(h.precipitation, i - 1, i + 1),
      codes,
      cape: maxOver(h.cape, i - 1, i + 1),
      levels: LEVELS_HPA.map((p) => ({ tC: h[`temperature_${p}hPa`]?.[i] ?? null, cc: h[`cloud_cover_${p}hPa`]?.[i] ?? null, gphM: h[`geopotential_height_${p}hPa`]?.[i] ?? null })),
    });
    for (const k of Object.keys(out)) out[k].push(s[k]);
  }
  if (h.wind_speed_10m && h.wind_direction_10m) {
    const whole = (v) => (v == null ? null : Math.round(v));
    out.wd = idxs.map((i) => whole(h.wind_direction_10m[i]));
    out.ws = idxs.map((i) => whole(h.wind_speed_10m[i]));
    out.wg = idxs.map((i) => whole(maxOver(h.wind_gusts_10m, i - 1, i + 1)));
  }
  return out;
}

export const GRID_LAYERS = ["lice", "hice", "ceil", "vis", "prec", "thun"];

/**
 * Assemble the published files.
 * @param {object} grid  makeGrid() result
 * @param {Map<number, object>} gridLocs  cell index -> Open-Meteo location
 * @param {Map<string, object>} fieldLocs field code -> Open-Meteo location
 * @param {string[]} times  hourly `time` array (UTC, "YYYY-MM-DDTHH:MM")
 */
export function buildWxFiles({ grid, gridLocs, fieldLocs, times, model, generatedAt }) {
  const idxs = stepIndices(times);
  const steps = idxs.map((i) => `${times[i].slice(0, 16)}Z`);
  const cells = grid.nlat * grid.nlon;
  const series = new Map();
  for (const [k, loc] of gridLocs) series.set(k, deriveSeries(loc, idxs));

  // the cruise wind is published only when every cell has it: a hole would read as calm air
  const winds = new Map();
  for (const [k, loc] of gridLocs) winds.set(k, windSeries(loc, idxs));
  const hasWind = winds.size > 0 && [...winds.values()].every(Boolean);

  // one file per UTC date; each layer is [step][cell]
  const dates = [...new Set(steps.map((s) => s.slice(0, 10)))];
  const days = {};
  for (const date of dates) {
    const stepIdx = steps.map((s, n) => (s.startsWith(date) ? n : -1)).filter((n) => n >= 0);
    const layers = {};
    for (const layer of GRID_LAYERS) {
      const fill = layer === "ceil" ? NO_CEILING : layer === "vis" ? 100 : 0;
      layers[layer] = stepIdx.map((n) => {
        const arr = new Array(cells).fill(fill);
        for (const [k, s] of series) arr[k] = s[layer][n];
        return arr;
      });
    }
    for (const layer of hasWind ? ["wu", "wv"] : []) {
      layers[layer] = stepIdx.map((n) => {
        const arr = new Array(cells).fill(0);
        for (const [k, w] of winds) arr[k] = w[layer][n];
        return arr;
      });
    }
    days[date] = { date, steps: stepIdx.map((n) => steps[n]), layers };
  }

  const fields = {};
  for (const [code, loc] of fieldLocs) fields[code] = deriveSeries(loc, idxs);

  return {
    index: {
      generatedAt,
      model,
      steps,
      grid: { lat0: grid.lat0, lon0: grid.lon0, step: grid.step, nlat: grid.nlat, nlon: grid.nlon, cov: grid.cov.join("") },
      dates,
      ...(hasWind ? { wind: { hPa: WIND_HPA, ft: WIND_FT } } : {}),
    },
    days,
    fields: { generatedAt, steps, fields },
  };
}
