import { test } from "node:test";
import assert from "node:assert/strict";
import { showStopper, runwayEnds } from "../../assets/js/planner/notams.js";
import { closuresAt, closureFlags, closuresHtml, dayWindow } from "../../assets/js/planner/closures.js";

const at = (s) => new Date(`2026-12-${s}:00Z`);
const notam = (text, start = "2026-12-01T00:00:00Z", end = "2026-12-31T00:00:00Z", number = "12/001") => ({ text, start, end, number, kind: "Runway closed" });
const file = (fields) => ({ builtAt: "2026-12-22T09:00:00Z", checked: Object.keys(fields), fields });
const rwy = (...ids) => ({ runways: ids.map((id) => ({ id, len: 8000, width: 150 })) });

test("closure labels, from real notices: civil-only, by the hour and 'except military' are not outright closures", () => {
  const cases = {
    "AD AP CLSD": "Airport closed",
    "AIRPORT CLOSED TO TRANSIENT": "Airport closed",
    "AD AP CLSD TO COMMERCIAL AIR CARRIER DIVERTS EXC EMERG ACFT": "Airport restricted",
    "AD AP CLSD TO NON SKED TRANSIENT GA ACFT EXC 24HR PPR 702-261-7775": "Airport restricted",
    "AD AP CLSD EXC 24HR PPR 417-334-8234 SUN MON WED THU FRI SAT 0600-1200": "Airport restricted",
    "RWY 03R/21L CLSD EXC MIL ACFT, MED EVAC, PART 121, 24HR PPR 928-941-2396 FOR PART 91 AND PART 135": "Runway restricted",
    "RWY 15L/33R CLSD EXC MIL ACFT LGT OUT TRG OPS DLY SS-SR": "Runway closed",
    "RWY 04/22 CLSD EXC TAX 30MIN PPR 121.90": "Runway closed",
    "RWY 02/20 CLSD EXC XNG TWY U1, U4, H, C": "Runway closed",
    "AD AP 100LL FUEL NOT AVBL": "Avgas unavailable",
    "AD AP FUEL NOT AVBL": "Fuel unavailable",
    "AD AP JET A FUEL NOT AVBL": "Fuel unavailable",
    "AD AP 100LL AND JET A FUEL NOT AVBL": "Fuel unavailable",
  };
  for (const [text, kind] of Object.entries(cases)) assert.equal(showStopper(text), kind, text);
  assert.deepEqual(runwayEnds("RWY 08/26 AND 17L CLSD"), ["8", "26", "17L"]);
  assert.deepEqual(runwayEnds("RWY 05/23 CLSD EXC TAX BTN RWY 09/27 AND TWY B"), ["5", "23"], "only the runway it is about");
});

test("a field is closed only when nothing usable is open for the whole window", () => {
  const level = (field, notams, from = at("22T15:00"), to = from) => closuresAt("KAAA", file({ KAAA: notams }), field, from, to).level;
  assert.equal(level(rwy("17/35"), [notam("RWY 17/35 CLSD")]), "closed", "its only runway");
  assert.equal(level(rwy("17/35", "8/26"), [notam("RWY 17/35 CLSD")]), "partial");
  assert.equal(level(rwy("17/35", "8/26"), [notam("RWY 17/35 CLSD"), notam("RWY 08/26 CLSD")]), "closed", "both, whatever the zeros");
  assert.equal(level(rwy("17/35"), [notam("RWY 17 CLSD")]), "partial", "one end is not the runway");
  assert.equal(level(rwy("17/35"), [notam("RWY 17/35 CLSD EXC MIL ACFT")]), null, "open to us: listed, not marked");
  assert.equal(level(rwy("17/35"), [notam("RWY 04/22 CLSD")]), null, "a short runway is no loss");
  assert.equal(level({}, [notam("RWY 04/22 CLSD")]), "partial", "no runway list: do not assume");
  assert.equal(level(rwy("17/35"), [notam("AD AP 100LL FUEL NOT AVBL")]), null, "a T-6 burns jet fuel");
  assert.equal(level(rwy("17/35"), [notam("AD AP FUEL NOT AVBL")]), "partial");
  const morning = [notam("AD AP CLSD", "2026-12-22T14:00:00Z", "2026-12-22T17:00:00Z")];
  assert.equal(level({}, morning), "closed");
  assert.equal(level({}, morning, at("22T14:00"), at("23T00:00")), "partial", "part of the day");
  assert.equal(level({}, morning, at("22T18:00")), null, "over");
  assert.equal(closuresAt("KZZZ", null, {}, at("22T15:00")).level, null, "no file");
});

test("the day a pin is judged by: 8 to 6, or what is left of today", () => {
  const now = new Date(2026, 11, 22, 14, 30);
  assert.deepEqual(dayWindow("2026-12-23", now), { from: new Date(2026, 11, 23, 8), to: new Date(2026, 11, 23, 18) });
  assert.deepEqual(dayWindow("2026-12-22", now), { from: now, to: new Date(2026, 11, 22, 18) });
  const late = new Date(2026, 11, 22, 21);
  assert.deepEqual(dayWindow("2026-12-22", late), { from: late, to: late });
});

test("leg warnings: at landing, and at takeoff only for what is new since landing there", () => {
  const f = file({ KBBB: [notam("RWY 17/35 CLSD", "2026-12-22T20:00:00Z", "2026-12-24T00:00:00Z", "12/9")], KAAA: [notam("RWY 13/31 CLSD")] });
  const fields = { KAAA: rwy("13/31", "4/22"), KBBB: rwy("17/35") };
  const leg1 = { from: "KEND", to: "KAAA", dep: at("22T14:00"), eta: at("22T15:00") };
  const leg2 = { from: "KAAA", to: "KBBB", dep: at("22T18:00"), eta: at("22T19:00") };
  const leg3 = { from: "KBBB", to: "KEND", dep: at("22T21:00"), eta: at("22T22:00") };
  const flags = (leg, prev) => closureFlags(leg, prev, f, (c) => fields[c]);
  assert.match(flags(leg1)[0].text, /^KAAA runway closed at landing: RWY 13\/31 CLSD \(NOTAM 12\/001, until Dec 31 00:00Z\)$/);
  assert.deepEqual(flags(leg2, leg1), [], "KAAA was already reported; KBBB is open when it lands");
  assert.deepEqual(flags(leg3, leg2).map((x) => x.level), ["bad", "warn"], "it closes while the crew is on the ground");
  assert.match(flags(leg3, leg2)[0].text, /KBBB closed at takeoff: its only 4,000 ft runway is closed/);
  assert.deepEqual(closureFlags(leg1, null, null, () => null), []);
});

test("the field sheet lists closures now and ahead, never says 'none' without data, and escapes the text", () => {
  const now = at("22T15:00");
  const f = file({ KAAA: [notam("RWY 13/31 CLSD <img src=x>", "2026-12-24T12:00:00Z"), notam("RWY 13/31 CLSD <img src=x>", "2026-12-24T12:00:00Z"), notam("RWY 4/22 CLSD", "2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z")], KBBB: [] });
  const html = closuresHtml({ code: "KAAA", ...rwy("13/31") }, f, now);
  assert.equal(html.match(/<li>/g).length, 1, "expired and repeated notices are dropped");
  assert.match(html, /from Dec 24 12:00Z/);
  assert.doesNotMatch(html, /<img/);
  assert.match(closuresHtml({ code: "KBBB" }, f, now), /None found/);
  assert.match(closuresHtml({ code: "KBBB" }, f, at("24T15:00")), /2 days old/);
  assert.match(closuresHtml({ code: "KCCC" }, f, now), /not checked/);
  assert.match(closuresHtml({ code: "KAAA" }, null, now), /not loaded/);
});
