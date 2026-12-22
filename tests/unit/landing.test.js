import { test } from "node:test";
import assert from "node:assert/strict";
import { wetAt, bestRunway, windCode, windLine, landingInfo, alternateText, crosswindWarning } from "../../assets/js/planner/landing.js";
import { trueHeading, variationEast, usableRunways } from "../../scripts/build-fields.js";
import { deriveSeries, fieldVariables } from "../../assets/js/planner/wx-model.js";

const rwy = (id, hdg, len = 8000) => ({ id, hdg, len, width: 150 });
const ETA = new Date("2026-12-22T15:00:00Z");

test("best runway: into the wind, least crosswind, open, then longest", () => {
  const two = [rwy("17/35", 176), rwy("8/26", 86)];
  assert.deepEqual(bestRunway(two, { wd: 176, ws: 20, wg: 28 }), { end: "17", cross: 0, gust: 0 });
  assert.deepEqual(bestRunway(two, { wd: 356, ws: 20 }), { end: "35", cross: 0, gust: 0 }, "the other end");
  assert.deepEqual(bestRunway([two[0]], { wd: 86, ws: 20, wg: 28 }), { end: bestRunway([two[0]], { wd: 86, ws: 20 }).end, cross: 20, gust: 28 }, "straight across");
  assert.deepEqual(bestRunway([two[0]], { wd: 206, ws: 20, wg: 30 }), { end: "17", cross: 10, gust: 15 }, "30 degrees off is half");
  assert.equal(bestRunway(two, { wd: 176, ws: 20 }, new Set(["17", "35"])).end, "8", "17/35 is closed; 8 has the crosswind but no tailwind");
  assert.equal(bestRunway([rwy("17L/35R", 176, 6000), rwy("17R/35L", 176, 9800)], { wd: 180, ws: 10 }).end, "17R");
  assert.equal(bestRunway([{ id: "17/35", len: 8000 }], { wd: 176, ws: 20 }), null, "no heading: say nothing");
  assert.equal(bestRunway(undefined, { wd: 176, ws: 20 }), null);
});

test("wind as it is written, gusts only when they matter", () => {
  assert.equal(windCode({ wd: 203, ws: 18, wg: 27 }), "200/18G27");
  assert.equal(windCode({ wd: 4, ws: 8, wg: 10 }), "360/08");
  assert.equal(windCode({ wd: 90, ws: 2, wg: 9 }), "calm");
  assert.equal(windCode({ wd: null, ws: null }), "");
  assert.equal(windCode(null), "");
});

test("landing: warns over the limit and offers the nearest approved, open, better fields", () => {
  const clear = { ceil: 255, vis: 100, wd: 180, ws: 5, wg: 6 };
  const wx = { KDST: { ceil: 8, vis: 100, wd: 90, ws: 20, wg: 28 }, KLOW: { ...clear, ceil: 15 }, KWND: { ...clear, wd: 90, ws: 25, wg: 30 }, KSHT: clear, KNOT: clear, KAAA: clear, KBBB: { ...clear, ceil: 25 }, KCCC: clear, KDDD: clear, KFAR: clear };
  const field = (code, dLat, extra = {}) => ({ code, lat: 36 + dLat, lon: -98, hasPosition: true, land: "Approved", fuel: "Approved", runways: [rwy("18/36", 180)], ...extra });
  const fields = [field("KDST", 0), field("KLOW", 0.2), field("KWND", 0.3), field("KSHT", 0.4), field("KNOT", 0.5, { land: "Not Approved" }), field("KNOW", 0.55), field("KAAA", 0.6, { fuel: "Not Approved" }), field("KBBB", 0.7, { fuel: "See Comments" }), field("KCCC", 1), field("KDDD", 1.2), field("KFAR", 3)];
  const file = { builtAt: "2026-12-22T09:00:00Z", checked: ["KSHT"], fields: { KSHT: [{ text: "AD AP CLSD", start: "2026-12-01T00:00:00Z", end: null }] } };
  const ctx = { forecastAt: (c) => wx[c] || null, file, fieldFor: (c) => fields.find((f) => f.code === c), fields, limitKts: 15, tas: 300 };
  const r = landingInfo({ to: "KDST", eta: ETA }, ctx);
  assert.equal(r.tooMuch, true);
  assert.equal(windLine(r.wind).replace(/on (18|36)/, "on X"), "090/20G28, 20 kt crosswind on X (28 in gusts)");
  assert.match(crosswindWarning("KDST", r.wind), /^Crosswind at KDST: 28 kt on the best open runway \((18|36)\), limit 15 kt, wind 090\/20G28$/);
  assert.equal(r.alt.ceilHundreds, 8);
  assert.deepEqual(r.alternates.map(alternateText), ["KAAA 36 nm, VFR, no fuel", "KBBB 42 nm, MVFR, fuel: see comments", "KCCC 60 nm, VFR"], "low, windy, closed, unapproved and unforecast fields are passed over");
  assert.equal(landingInfo({ to: "KCCC", eta: ETA }, ctx).alternates, null, "nothing wrong, nothing offered");
  assert.ok(landingInfo({ to: "KSHT", eta: ETA }, ctx).alternates.length, "closed at landing");
  assert.deepEqual(landingInfo({ to: "KDST", eta: ETA }, { ...ctx, fields: [fields[0]] }).alternates, [], "asked for, none found");
  const old = landingInfo({ to: "KCCC", eta: ETA }, { ...ctx, forecastAt: () => ({ ceil: 255, vis: 100 }) });
  assert.deepEqual([old.wind, old.tooMuch], [null, false], "a forecast built before winds");
});

test("runway headings are true: surveyed, reversed, or number plus variation", () => {
  const ends = [{ RWY_ID: "17/35", RWY_END_ID: "17", TRUE_ALIGNMENT: "181" }, { RWY_ID: "17/35", RWY_END_ID: "35", TRUE_ALIGNMENT: "1" }, { RWY_ID: "08/26", RWY_END_ID: "08", TRUE_ALIGNMENT: "" }, { RWY_ID: "08/26", RWY_END_ID: "26", TRUE_ALIGNMENT: "267" }];
  assert.equal(trueHeading("17/35", ends, 5), 181);
  assert.equal(trueHeading("08/26", ends, 5), 87);
  assert.equal(trueHeading("01/19", [], -14), 356, "west variation, across north");
  assert.equal(trueHeading("13/31", [], NaN), null);
  assert.equal(trueHeading("NE/SW", [], 5), null);
  assert.equal(variationEast({ MAG_VARN: "4", MAG_HEMIS: "W" }), -4);
  assert.ok(Number.isNaN(variationEast({ MAG_VARN: "" })));
  assert.deepEqual(usableRunways([{ RWY_ID: "17/35", RWY_LEN: "9000", RWY_WIDTH: "150", SURFACE_TYPE_CODE: "CONC" }], 4000, 75, ends)[0], { id: "17/35", len: 9000, width: 150, surface: "CONC", hdg: 181 });
});

test("forecast build: fields get surface wind, the peak gust around the hour", () => {
  assert.ok(fieldVariables().includes("wind_gusts_10m"));
  const s = deriveSeries({ elevation: 0, hourly: { wind_speed_10m: [5.4, 6, 7], wind_direction_10m: [100, 110, 120], wind_gusts_10m: [9, 10, 21] } }, [1]);
  assert.deepEqual([s.wd, s.ws, s.wg], [[110], [6], [21]]);
  assert.equal("wd" in deriveSeries({ hourly: {} }, [0]), false, "the grid has none");
});

test("a wet runway has the lower limit: rain at landing or in the two hours before", () => {
  const rainAt = (hour) => (code, at) => ({ ceil: 255, vis: 100, wd: 90, ws: 9, wg: 10, prec: at.getUTCHours() === hour ? 3 : 0 });
  assert.equal(wetAt(rainAt(15), "K", ETA), true);
  assert.equal(wetAt(rainAt(13), "K", ETA), true, "it rained two hours before");
  assert.equal(wetAt(rainAt(12), "K", ETA), false);
  assert.equal(wetAt(rainAt(16), "K", ETA), false, "rain after landing");
  const f = { code: "KDST", lat: 36, lon: -98, hasPosition: true, land: "Approved", runways: [rwy("18/36", 180)] };
  const at = (forecastAt, wetLimitKts = 7) => landingInfo({ to: "KDST", eta: ETA }, { forecastAt, file: null, fieldFor: () => f, fields: [f], limitKts: 15, wetLimitKts, tas: 300 });
  const dry = at(rainAt(3));
  assert.deepEqual([dry.tooMuch, dry.wind.limit], [false, 15]);
  const wet = at(rainAt(14));
  assert.deepEqual([wet.tooMuch, wet.wind.limit], [true, 7]);
  assert.match(crosswindWarning("KDST", wet.wind), /10 kt .* limit 7 kt on a wet runway/);
  assert.match(windLine(wet.wind), /runway likely wet$/);
  const edge = (ws) => at(() => ({ ceil: 255, vis: 100, wd: 90, ws, wg: ws, prec: 5 })).tooMuch;
  assert.deepEqual([edge(6), edge(7)], [false, true], "warns at the limit itself");
});
