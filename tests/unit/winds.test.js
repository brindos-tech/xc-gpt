import { test } from "node:test";
import assert from "node:assert/strict";
import { legWind, groundSpeed, pointAlong, windText } from "../../assets/js/planner/winds.js";
import { tripLegs, scheduleTrip, legsWithWind, gasText } from "../../assets/js/planner/trip.js";
import { gridVariables, hourlyVariables, windSeries, buildWxFiles, WIND_HPA } from "../../assets/js/planner/wx-model.js";
import { createWxData } from "../../assets/js/planner/wx-data.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ""} ${a} vs ${b}`);
const config = { aircraft: { cruiseKts: 300, legRangeNm: 400 } };
const base = { icao: "KEND", lat: 36.34, lon: -97.92, tz: "America/Chicago" };
const west = { code: "KWST", name: "West", state: "CO", lat: 38, lon: -104.5 }; // ~330 nm
const wind = (u, v) => () => ({ u, v });

test("ground speed: head, tail and cross wind", () => {
  near(groundSpeed(300, 0, { u: 0, v: -60 }), 240, 0.01, "northbound into a north wind");
  near(groundSpeed(300, Math.PI / 2, { u: 60, v: 0 }), 360, 0.01, "eastbound with a west wind");
  near(groundSpeed(300, 0, { u: 60, v: 0 }), Math.sqrt(300 ** 2 - 60 ** 2), 0.01, "a crosswind costs a little");
  const mid = pointAlong({ lat: 36, lon: -98 }, { lat: 36, lon: -98 }, 0.5);
  assert.deepEqual(mid, { lat: 36, lon: -98 });
});

test("a leg's wind: slower out, faster back; holes borrow a neighbour; none is null", () => {
  const leg = (from, to, windAt) => legWind({ from, to, dep: new Date("2026-12-22T15:00:00Z"), tas: 300, windAt });
  const out = leg(base, west, wind(60, 0));
  const back = leg(west, base, wind(60, 0));
  assert.ok(out.mins > back.mins * 1.3);
  assert.match(windText(out), /^5\d kt headwind$/);
  assert.match(windText(back), /^5\d kt tailwind$/);
  assert.equal(windText({ headKt: -3 }), "light winds aloft");
  let n = 0;
  near(leg(base, west, () => (n++ === 0 ? null : { u: 60, v: 0 })).mins, out.mins, 0.01);
  assert.equal(leg(base, west, () => null), null);
  assert.equal(leg(base, west, undefined), null);
});

test("the schedule uses the wind: landing time, the next takeoff and the gas warning", () => {
  const stops = [{ field: west, ron: false }];
  const still = tripLegs(base, [west], config);
  assert.equal(still.legs[0].overRange, false);
  const plan = (windAt) => {
    const schedule = scheduleTrip({ origin: base, stops, legs: still.legs, tripDate: "2026-12-22", windAt, tas: 300 });
    return { schedule, legs: legsWithWind(still, schedule, config) };
  };
  const calm = plan(undefined);
  assert.equal(calm.schedule[0].wind, null);
  assert.equal(calm.legs.totalMins, still.totalMins, "no forecast: as before");
  const windy = plan(wind(90, 0));
  assert.ok(windy.schedule[0].eta > calm.schedule[0].eta);
  assert.ok(windy.schedule[1].dep > calm.schedule[1].dep, "the next leg follows the later landing");
  assert.equal(windy.legs.legs[0].overRange, true, "330 nm into 90 kt is more gas than 400 nm");
  assert.match(gasText(windy.legs.legs[0], 400), /^Tight on gas: with the headwind, 3\d\d nm flies like 4\d\d$/);
  near(windy.legs.totalMins, windy.legs.legs[0].mins + windy.legs.legs[1].mins, 0.001);
  const far = { ...west, lon: -107 };
  const long = tripLegs(west, [], config, false);
  assert.equal(long.legs.length, 0);
  const eastbound = tripLegs({ ...far, icao: "KFAR" }, [{ code: "KEND", ...base }], config, false);
  const sch = scheduleTrip({ origin: { ...far, icao: "KFAR", tz: "America/Denver" }, stops: [{ field: { ...base, state: "OK" } }], legs: eastbound.legs, tripDate: "2026-12-22", windAt: wind(90, 0), tas: 300 });
  const tail = legsWithWind(eastbound, sch, config).legs[0];
  assert.equal(tail.overRange, true, "a tailwind never clears the warning");
  assert.equal(gasText(tail, 400), "Tight on gas (400+ nm)");
});

test("forecast build: the cruise wind is requested for the grid and published as east/north knots", async () => {
  assert.ok(!hourlyVariables().some((v) => v.startsWith("wind")));
  assert.ok(gridVariables().includes(`wind_speed_${WIND_HPA}hPa`));
  assert.ok(gridVariables().length <= hourlyVariables().length + 1, "stays inside the weather service's allowance");
  const times = Array.from({ length: 48 }, (_, h) => new Date(Date.UTC(2026, 11, 22, h)).toISOString().slice(0, 16));
  const loc = (speed, from) => ({ elevation: 0, hourly: { time: times, [`wind_speed_${WIND_HPA}hPa`]: times.map((_, h) => (h >= 24 ? speed * 2 : speed)), [`wind_direction_${WIND_HPA}hPa`]: times.map(() => from) } });
  assert.deepEqual(windSeries(loc(60, 270), [0]), { wu: [60], wv: [0] }, "from the west: moving east");
  assert.deepEqual(windSeries(loc(50, 360), [0]), { wu: [0], wv: [-50] }, "from the north: moving south");
  const grid = { lat0: 36, lon0: -98, step: 1, nlat: 2, nlon: 2, cov: [1, 1, 1, 1] };
  const build = (l) => buildWxFiles({ grid, gridLocs: new Map([0, 1, 2, 3].map((k) => [k, l(k)])), fieldLocs: new Map(), times, model: "t", generatedAt: "2026-12-22T00:00:00Z" });
  const files = build(() => loc(60, 270));
  assert.equal(files.index.wind.ft, 24000);
  const holed = build((k) => (k === 2 ? { elevation: 0, hourly: { time: times } } : loc(60, 270)));
  assert.equal(holed.index.wind, undefined, "a hole must not read as calm");
  assert.equal(holed.days["2026-12-22"].layers.wu, undefined);

  // read back in the browser's loader: between steps, across midnight, past the end, and before a day has loaded
  const wx = createWxData(async (url) => (url.endsWith("index.json") ? files.index : files.days[url.slice(-15, -5)]));
  await wx.init();
  const asked = [];
  const q = (iso) => wx.windAt(36.5, -97.5, new Date(iso), (d) => asked.push(d));
  assert.equal(q("2026-12-22T22:30:00Z"), null);
  assert.deepEqual(asked, ["2026-12-22", "2026-12-23"]);
  await Promise.all(asked.map((d) => wx.loadDay(d)));
  assert.deepEqual(q("2026-12-22T12:00:00Z"), { u: 60, v: 0 });
  near(q("2026-12-22T22:30:00Z").u, 90, 0.01, "halfway from 60 to 120");
  assert.equal(q("2026-12-30T00:00:00Z"), null, "past the forecast");
  assert.equal(wx.windAt(10, -40, new Date("2026-12-22T12:00:00Z")), null, "outside the grid");
});
