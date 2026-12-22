#!/usr/bin/env node
// 8-day gridded weather for the planner overlays, from Open-Meteo (free, no
// key): pressure-level temperature / cloud cover / geopotential height plus
// surface visibility, precip, weather code and CAPE, at a 1° grid around the
// four departure bases and at every nav-list field. assets/js/planner/wx-model.js
// turns that into icing / ceiling / flight-category / precip / thunder.
//
// Output: data/generated/wx/{index.json, fields.json, YYYY-MM-DD.json}. The
// weather workflow publishes these on the `wx-data` branch (replaced each run)
// rather than committing them to main, so 3-hourly forecast files never
// accumulate in history.
//
//   node scripts/fetch-wx.js            full run
//   node scripts/fetch-wx.js --probe    one request, print the response shape

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { sleep } from "./lib/http.js";
import { hourlyVariables, gridVariables, WIND_HPA, makeConusGrid, gridPoint, buildWxFiles } from "../assets/js/planner/wx-model.js";

const OUT_DIR = path.resolve("data/generated/wx");
const MODEL = "gfs_seamless";
const FORECAST_DAYS = 9; // UTC today .. +8 covers local today .. +7 across the US
const BASE = "https://api.open-meteo.com/v1/forecast";

// Open-Meteo's free tier allows about 600 calls a minute, 5,000 an hour and 10,000 a day, and counts a location with
// more than 10 variables as several calls (33 variables: about 3.3). A full run is ~1,300 locations, so it is paced
// to stay under the per-minute limit, and a refusal (HTTP 429, often caused by others sharing GitHub's runner
// addresses) is waited out instead of failing the build.
const CHUNK = 50;
const LOCATIONS_PER_MINUTE = 150;
const WAIT_MINUTES = [1, 2, 3, 5, 8, 10, 10, 10]; // after each refusal of the same batch: ~49 minutes in all

/**
 * What to do after Open-Meteo refuses a batch: wait and try again, or give up.
 * @returns {{waitMs:number}|{giveUp:string}}
 */
export function afterRefusal(status, body, attempt) {
  let reason = String(body || "").slice(0, 200);
  try {
    reason = JSON.parse(body).reason || reason;
  } catch {
    // not JSON: keep the text
  }
  const what = `HTTP ${status}${reason ? `: ${reason}` : ""}`;
  if (status !== 429 && status < 500) return { giveUp: what };
  if (/daily/i.test(reason)) return { giveUp: `${what} (the daily limit resets at midnight UTC; waiting would not help)` };
  if (attempt >= WAIT_MINUTES.length) return { giveUp: `${what} (still refused after ${WAIT_MINUTES.reduce((a, b) => a + b, 0)} minutes of waiting)` };
  return { waitMs: WAIT_MINUTES[attempt] * 60000, what };
}

async function fetchChunk(points, variables) {
  const url =
    `${BASE}?latitude=${points.map((p) => p.lat.toFixed(4)).join(",")}` +
    `&longitude=${points.map((p) => p.lon.toFixed(4)).join(",")}` +
    `&hourly=${variables.join(",")}&wind_speed_unit=kn&models=${MODEL}&forecast_days=${FORECAST_DAYS}` +
    `&timezone=GMT&cell_selection=nearest`;
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      const plan = afterRefusal(503, `network error: ${err.message}`, attempt);
      if (plan.giveUp) throw new Error(`Open-Meteo: ${plan.giveUp}`);
      console.log(`  ${plan.what}; trying again in ${plan.waitMs / 60000} min`);
      await sleep(plan.waitMs);
      continue;
    }
    if (res.ok) {
      const data = await res.json();
      const arr = Array.isArray(data) ? data : [data];
      if (arr.length !== points.length) throw new Error(`Open-Meteo returned ${arr.length} locations for ${points.length} points`);
      return arr;
    }
    const plan = afterRefusal(res.status, await res.text().catch(() => ""), attempt);
    if (plan.giveUp) throw new Error(`Open-Meteo: ${plan.giveUp}`);
    console.log(`  Open-Meteo refused (${plan.what}); trying the same batch again in ${plan.waitMs / 60000} min`);
    await sleep(plan.waitMs);
  }
}

async function fetchAll(points, variables) {
  const out = [];
  const perChunkMs = (CHUNK / LOCATIONS_PER_MINUTE) * 60000;
  for (let i = 0; i < points.length; i += CHUNK) {
    const started = Date.now();
    out.push(...(await fetchChunk(points.slice(i, i + CHUNK), variables)));
    console.log(`  ${Math.min(i + CHUNK, points.length)}/${points.length}`);
    if (i + CHUNK < points.length) await sleep(Math.max(0, perChunkMs - (Date.now() - started)));
  }
  return out;
}

async function main() {
  const factsFile = JSON.parse(await readFile("data/generated/field-facts.json", "utf-8"));
  const grid = makeConusGrid(); // the whole lower 48, so any base or destination has a forecast
  const cellIdx = grid.cov.map((c, k) => (c ? k : -1)).filter((k) => k >= 0);
  const fieldCodes = Object.entries(factsFile.facts).filter(([, f]) => Number.isFinite(f.lat) && Number.isFinite(f.lon)).map(([code]) => code);
  console.log(`Grid ${grid.nlat}x${grid.nlon}, ${cellIdx.length} cells over the lower 48; ${fieldCodes.length} fields.`);

  if (process.argv.includes("--probe")) {
    const [loc] = await fetchChunk([{ lat: 36.3392, lon: -97.9166 }], gridVariables());
    const h = loc.hourly;
    console.log("keys:", Object.keys(loc).join(","), "elevation:", loc.elevation, "units:", JSON.stringify(loc.hourly_units).slice(0, 400));
    console.log("hours:", h.time.length, h.time[0], "…", h.time.at(-1));
    for (const k of [`wind_speed_${WIND_HPA}hPa`, `wind_direction_${WIND_HPA}hPa`, "visibility", "precipitation", "cape", "weather_code", "temperature_850hPa", "cloud_cover_850hPa", "geopotential_height_850hPa"]) {
      console.log(k, JSON.stringify(h[k]?.slice(0, 6)), "nulls:", h[k]?.filter((v) => v == null).length);
    }
    return;
  }

  console.log("Fetching grid…");
  const gridResp = await fetchAll(cellIdx.map((k) => gridPoint(grid, k)), gridVariables());
  console.log("Fetching fields…");
  const fieldResp = await fetchAll(fieldCodes.map((c) => ({ lat: factsFile.facts[c].lat, lon: factsFile.facts[c].lon })), hourlyVariables());

  const times = gridResp[0].hourly.time;
  const gridLocs = new Map(cellIdx.map((k, n) => [k, gridResp[n]]));
  const fieldLocs = new Map(fieldCodes.map((c, n) => [c, fieldResp[n]]));
  const files = buildWxFiles({ grid, gridLocs, fieldLocs, times, model: MODEL, generatedAt: new Date().toISOString() });

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(path.join(OUT_DIR, "index.json"), JSON.stringify(files.index));
  await writeFile(path.join(OUT_DIR, "fields.json"), JSON.stringify(files.fields));
  for (const [date, day] of Object.entries(files.days)) await writeFile(path.join(OUT_DIR, `${date}.json`), JSON.stringify(day));
  if (!files.index.wind) console.log("::warning::no cruise winds in this forecast: the flight plan will use still-air times");
  console.log(`Wrote ${files.index.steps.length} steps over ${files.index.dates.length} dates to ${OUT_DIR}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
