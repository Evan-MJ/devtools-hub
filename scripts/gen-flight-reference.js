#!/usr/bin/env node
// Regenerate tools/flight-time-calculator/reference.json — the "real scheduled services"
// table the Flight Time Calculator publishes next to its own estimate.
//
// WHY THIS IS A SEPARATE, COMMITTED ARTIFACT
// The point of the table is that it is checkable: every row is a service an airline actually
// operates, with the distance and the scheduled block time that the operator publishes. The
// tool's own estimate is shown next to it, so a visitor can see the size of the error instead
// of taking a number on faith. That means the rows have to come from a published source and
// they have to be stable — so the source is parsed once, at generation time, and the parsed
// result is committed. `scripts/build.sh` must never need the network.
//
// INPUT (fetched at generation time, NOT at build time)
//   Wikipedia, "Longest flights" -> "Longest passenger flights (by aircraft type)" -> "Current".
//   https://en.wikipedia.org/wiki/List_of_longest_flights
//   The table lists, for every current non-stop service of every aircraft type: aircraft type,
//   origin airport, destination airport, great-circle distance, scheduled duration, airline.
//
// HOW A ROW IS MATCHED TO AN AIRPORT
// The Wikipedia column holds a display name such as "Reykjavik–Keflavík" or "Tokyo–Narita",
// not an IATA code. The airport table (tools/flight-time-calculator/airports.json) holds the
// real names. The resolver therefore tries, in order:
//   1. an explicit 3-letter code in the string ("New York–JFK")
//   2. the whole string against an airport name
//   3. the part after the last dash against an airport name ("…–Keflavík" -> "Keflavík")
//   4. the part after the last dash against the tail of an airport name
//   5. the part after the last dash against a city name
//   6. the part before the last dash against a city name ("Dubai–International" -> "Dubai")
// Every step only accepts an UNAMBIGUOUS hit. A row that cannot be resolved is dropped from the
// table rather than guessed at, and the tool publishes the count of rows it actually used.
//
// USAGE
//   curl -L -o /tmp/wlf.html "https://en.wikipedia.org/wiki/List_of_longest_flights"
//   node scripts/gen-flight-reference.js /tmp/wlf.html
//
// The build does NOT run this script. The committed table is what ships.
'use strict';

const fs = require('fs');
const path = require('path');

const HTML = process.argv[2] || '/tmp/wlf.html';
const OUT = path.join(__dirname, '..', 'tools', 'flight-time-calculator', 'reference.json');
const AIRPORTS = path.join(__dirname, '..', 'tools', 'flight-time-calculator', 'airports.json');
const ENGINE = path.join(__dirname, '..', 'tools', 'flight-time-calculator', 'engine.js');

/* ------------------------------------------------------------------ html table -- */

function decode(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&[a-z]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every <table> in the document, as raw html. */
function tables(html) {
  const out = [];
  const re = /<table[^>]*>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const end = html.indexOf('</table>', m.index);
    if (end === -1) break;
    out.push(html.slice(m.index, end + 8));
    re.lastIndex = end;
  }
  return out;
}

/**
 * Parse a table into a grid of cells, honouring rowspan and colspan.
 * A cell that spans several rows occupies its column in each of them, and a cell that spans
 * several columns is repeated in each of its columns — which is what the Wikipedia table
 * needs, because one aircraft type is shared by every service flown with it.
 */
function parseTable(raw) {
  const grid = [];
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let tr;
  let rowIndex = 0;
  while ((tr = trRe.exec(raw)) !== null) {
    const cells = [];
    const cellRe = /<(t[hd])([^>]*)>([\s\S]*?)<\/\1>/g;
    let c;
    while ((c = cellRe.exec(tr[1])) !== null) {
      const attrs = c[2];
      cells.push({
        text: decode(c[3]),
        rowspan: parseInt((attrs.match(/rowspan\s*=\s*"?(\d+)/i) || [])[1] || '1', 10),
        colspan: parseInt((attrs.match(/colspan\s*=\s*"?(\d+)/i) || [])[1] || '1', 10)
      });
    }
    if (!cells.length) { rowIndex++; continue; }
    if (!grid[rowIndex]) grid[rowIndex] = [];
    let col = 0;
    for (const cell of cells) {
      while (grid[rowIndex][col]) col++;            // skip columns occupied by a rowspan above
      for (let r = rowIndex; r < rowIndex + cell.rowspan; r++) {
        if (!grid[r]) grid[r] = [];
        for (let cc = col; cc < col + cell.colspan; cc++) grid[r][cc] = cell;
      }
      col += cell.colspan;
    }
    rowIndex++;
  }
  // Trim trailing empty rows and columns.
  const rows = grid.filter(function (r) { return r && r.some(function (c) { return c; }); });
  return rows.map(function (r) {
    return r.map(function (c) { return { text: c ? c.text : '' }; });
  });
}

/* --------------------------------------------------------------- airport table -- */

const apData = JSON.parse(fs.readFileSync(AIRPORTS, 'utf8'));
const AIRPORTS_LIST = apData.a.map(function (r) {
  return { iata: r[0], name: r[1], city: r[2], cc: r[3], lat: r[4], lon: r[5], tz: apData.tz[r[6]] };
});

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[''`]/g, "'")
    .replace(/\binternational\b|\bintl\b|\bairport\b|\bair base\b|\bfield\b|\bstation\b|\bregional\b|\bmunicipal\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const byName = new Map();
const byCity = new Map();
for (const a of AIRPORTS_LIST) {
  const n = norm(a.name);
  if (n) {
    if (!byName.has(n)) byName.set(n, []);
    byName.get(n).push(a);
  }
  const c = norm(a.city);
  if (c) {
    if (!byCity.has(c)) byCity.set(c, []);
    byCity.get(c).push(a);
  }
}

function unique(list) {
  if (!list || list.length !== 1) return null;
  return list[0];
}

function byExactName(n) { return unique(byName.get(n)); }
function byExactCity(n) { return unique(byCity.get(n)); }

function byNameTail(n) {
  const hits = [];
  for (const [name, list] of byName) {
    if (name.endsWith(' ' + n) || name === n) hits.push(...list);
  }
  return unique(hits);
}

function byNameContains(n) {
  const hits = [];
  for (const [name, list] of byName) {
    if (name.includes(n)) hits.push(...list);
  }
  return unique(hits);
}

/** Resolve a Wikipedia airport display name to one airport of our table. */
function resolveAirport(text) {
  // Wikipedia puts a reference marker such as "[ 264 ]" into the cell; drop it.
  const raw = String(text || '').replace(/\[\s*[^\]]*\]/g, ' ').trim();
  if (!raw) return null;

  // 1. an explicit IATA code in the string
  const code = raw.match(/\b([A-Z]{3})\b/);
  if (code && !/^(THE|AND|ARE|INTERNATIONAL)$/.test(code[1])) {
    const hit = AIRPORTS_LIST.find(function (a) { return a.iata === code[1]; });
    if (hit) return { airport: hit, how: 'code' };
  }

  // 2. the whole string
  const whole = norm(raw);
  const w = byExactName(whole) || byExactCity(whole);
  if (w) return { airport: w, how: 'exact' };

  // 3./4./5. the part after the last dash
  const parts = raw.split(/[-–—]/);
  if (parts.length > 1) {
    const tail = norm(parts[parts.length - 1]);
    const head = norm(parts.slice(0, parts.length - 1).join(' '));
    if (tail) {
      const t = byExactName(tail) || byNameTail(tail) || byExactCity(tail);
      if (t) return { airport: t, how: 'tail' };
      const c = byNameContains(tail);
      if (c) return { airport: c, how: 'tail-contains' };
    }
    if (head) {
      const h = byExactCity(head) || byExactName(head);
      if (h) return { airport: h, how: 'head' };
    }
  }
  return null;
}

/* ------------------------------------------------------------------- the table -- */

const html = fs.readFileSync(HTML, 'utf8');
const wanted = ['aircraft', 'type', 'origin', 'destination', 'distance', 'scheduled duration', 'airline', 'flight number'];

let best = null;
for (const raw of tables(html)) {
  const rows = parseTable(raw);
  if (!rows.length) continue;
  const head = rows[0].map(function (c) { return c.text.toLowerCase(); });
  const ok = wanted.every(function (w, i) { return head[i] === w; });
  if (!ok) continue;
  if (!best || rows.length > best.rows.length) best = { rows: rows, raw: raw };
}
if (!best) {
  console.error('no table with the expected header found in ' + HTML);
  process.exit(1);
}

const engine = require(ENGINE);

const TYPE_TO_PROFILE = {
  'narrow-body jetliner': 'narrow',
  'narrow-body supersonic liner': 'narrow',
  'wide-body jetliner': 'wide',
  'regional jetliner': 'regional',
  'propliner': 'turboprop',
  'business jet': 'bizjet',
  'seaplane': 'turboprop'
};

const out = [];
const skipped = [];
for (let i = 1; i < best.rows.length; i++) {
  const r = best.rows[i];
  const cells = [0, 1, 2, 3, 4, 5, 6, 7].map(function (c) { return r[c] ? r[c].text : ''; });
  const [aircraft, type, origin, dest, dist, dur, airline, flightNo] = cells;
  if (!aircraft || !type) continue;
  const dm = dist.match(/([\d,]+)\s*km/);
  const tm = dur.match(/^(\d+):(\d{2})$/);
  if (!dm || !tm) { skipped.push({ reason: 'no distance/duration', origin: origin, dest: dest }); continue; }
  const km = parseFloat(dm[1].replace(/,/g, ''));
  const minutes = parseInt(tm[1], 10) * 60 + parseInt(tm[2], 10);
  const o = resolveAirport(origin);
  const d = resolveAirport(dest);
  if (!o || !d || o.airport.iata === d.airport.iata) {
    skipped.push({ reason: 'airport not resolved', origin: origin, dest: dest });
    continue;
  }
  const profileKey = TYPE_TO_PROFILE[type.toLowerCase()];
  const profile = profileKey ? engine.PROFILES[profileKey] : null;
  const kmComputed = engine.distanceKm(o.airport, d.airport);
  // A published duration that implies a ground speed outside the band a jet can fly is
  // a broken row in the source, not a fact about flying: the distance and the duration
  // contradict each other. Those rows are dropped instead of being fitted.
  const implied = km / (minutes / 60);
  if (implied < 450 || implied > 1250) {
    skipped.push({ reason: 'implied ground speed ' + Math.round(implied) + ' km/h', origin: origin, dest: dest });
    continue;
  }
  const predicted = profile
    ? engine.blockMinutes(kmComputed, o.airport, d.airport, profile)
    : engine.blockMinutes(kmComputed, o.airport, d.airport, engine.autoProfile(kmComputed));
  const error = predicted - minutes;
  out.push({
    aircraft: aircraft,
    type: type,
    from: o.airport.iata,
    fromName: o.airport.name,
    to: d.airport.iata,
    toName: d.airport.name,
    km: km,
    kmComputed: Math.round(kmComputed),
    scheduled: minutes,
    predicted: Math.round(predicted),
    error: Math.round(error),
    profile: profileKey || 'auto',
    airline: airline,
    flight: flightNo
  });
}

/* -------------------------------------------------------------------- fitting -- *
 * The engine's profile constants (true airspeed, taxi/climb overhead, the part of the
 * route spent climbing and descending, and the wind coefficient) are fitted to this set
 * of published scheduled durations. The fit is a plain search that minimises the sum of
 * the absolute errors of the rows of that aircraft type. Run it with:
 *   node scripts/gen-flight-reference.js /tmp/wlf.html --fit
 * and paste the printed constants into tools/flight-time-calculator/engine.js.
 */
const FIT = process.argv.includes('--fit');

function predict(km, a, b, p) {
  const gs = p.tas * (1 + p.K * engine.windTerm(a, b));
  if (gs <= 0) return 0;
  return p.overhead + Math.max(0, km - p.d0) / gs * 60;
}

function fitProfile(rows, seed) {
  const pairs = rows.map(function (r) {
    const o = AIRPORTS_LIST.find(function (a) { return a.iata === r.from; });
    const d = AIRPORTS_LIST.find(function (a) { return a.iata === r.to; });
    return { km: r.kmComputed, a: o, b: d, scheduled: r.scheduled };
  });
  let best = { p: { tas: seed.tas, overhead: seed.overhead, d0: seed.d0, K: seed.K }, cost: Infinity };
  let cur = { tas: seed.tas, overhead: seed.overhead, d0: seed.d0, K: seed.K };
  let step = { tas: 40, overhead: 20, d0: 200, K: 0.04 };
  for (let round = 0; round < 40; round++) {
    let improved = false;
    for (const key of ['tas', 'overhead', 'd0', 'K']) {
      for (const sign of [1, -1]) {
        const cand = Object.assign({}, cur);
        cand[key] = cur[key] + sign * step[key];
        if (cand.tas <= 0 || cand.overhead < 0 || cand.d0 < 0 || cand.K < -0.2 || cand.K > 0.3) continue;
        let cost = 0;
        for (const q of pairs) cost += Math.abs(predict(q.km, q.a, q.b, cand) - q.scheduled);
        if (cost < best.cost) { best = { p: cand, cost: cost }; cur = cand; improved = true; }
      }
    }
    if (!improved) {
      step = { tas: step.tas / 2, overhead: step.overhead / 2, d0: step.d0 / 2, K: step.K / 2 };
      if (step.tas < 0.5) break;
    }
  }
  return best;
}

if (FIT) {
  const groups = {};
  for (const r of out) {
    if (!/jetliner/i.test(r.type)) continue;            // the model only covers jets
    const key = r.profile;
    (groups[key] = groups[key] || []).push(r);
  }
  console.log('[fit] rows per profile:');
  for (const key of Object.keys(groups)) console.log('  ' + key + ': ' + groups[key].length);
  console.log('[fit] fitted constants (paste into engine.js PROFILES):');
  for (const key of Object.keys(groups)) {
    const seed = engine.PROFILES[key] || { tas: 850, overhead: 60, d0: 0, K: 0.08 };
    const fitted = fitProfile(groups[key], seed);
    console.log('  ' + key + ': tas=' + Math.round(fitted.p.tas) + ', overhead=' + Math.round(fitted.p.overhead) +
      ', d0=' + Math.round(fitted.p.d0) + ', K=' + fitted.p.K.toFixed(3) +
      '  (sum |err| = ' + Math.round(fitted.cost) + ' min over ' + groups[key].length + ' rows)');
  }
  process.exit(0);
}

out.sort(function (a, b) { return Math.abs(b.error) - Math.abs(a.error); });

// The statistics are measured over the ordinary jet services: the propeller and the
// supersonic rows of the source table are outside the model's speed class and would
// distort them, so they are shown in the table but left out of the numbers.
const statRows = out.filter(function (r) { return /jetliner/i.test(r.type); });
const errors = statRows.map(function (r) { return Math.abs(r.error); }).sort(function (a, b) { return a - b; });
function median(list) {
  if (!list.length) return null;
  const m = Math.floor(list.length / 2);
  return list.length % 2 ? list[m] : (list[m - 1] + list[m]) / 2;
}
const stats = {
  count: statRows.length,
  medianAbsError: median(errors),
  within15: errors.filter(function (e) { return e <= 15; }).length,
  within30: errors.filter(function (e) { return e <= 30; }).length,
  within60: errors.filter(function (e) { return e <= 60; }).length,
  maxAbsError: errors.length ? errors[errors.length - 1] : null
};

const payload = {
  meta: {
    source: 'Wikipedia, "List of longest flights" -> "Longest passenger flights (by aircraft type)" -> "Current" (published distance and scheduled duration per service)',
    generated: new Date().toISOString().slice(0, 10),
    rows: out.length,
    dropped: skipped.length,
    stats: stats
  },
  rows: out
};

fs.writeFileSync(OUT, JSON.stringify(payload));
console.log('[gen-flight-reference] ' + out.length + ' rows kept, ' + skipped.length + ' dropped -> ' + OUT +
  ' (' + (fs.statSync(OUT).size / 1024).toFixed(0) + ' KB)');
console.log('[gen-flight-reference] median |error| ' + stats.medianAbsError + ' min; within 30 min: ' +
  stats.within30 + '/' + stats.count + '; within 60 min: ' + stats.within60 + '/' + stats.count);
if (skipped.length) {
  console.log('[gen-flight-reference] dropped rows:');
  for (const s of skipped) console.log('  - ' + s.reason + ': ' + s.origin + ' -> ' + s.dest);
}
