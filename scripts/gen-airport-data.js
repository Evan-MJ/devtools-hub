#!/usr/bin/env node
// Regenerate tools/flight-time-calculator/airports.json — the airport reference table the
// Flight Time Calculator searches.
//
// WHY THIS IS A SEPARATE, COMMITTED ARTIFACT
// The tool needs, for every airport it can be asked about: the IATA code, the airport and
// city names, the country, the coordinates, and the IANA time zone. Nothing on the site
// needs those coordinates, so there is no reason to make them a runtime API call — and
// calling one would break the site's "no key, no signup, no upload" promise for this tool.
//
// The table is therefore generated ONCE and committed, and the page fetches it lazily the
// first time the visitor touches an airport field.
//
// INPUTS (both public domain / open licences, fetched at generation time — NOT at build time)
//   1. OurAirports airports.csv — https://davidmegginson.github.io/ourairports-data/airports.csv
//      Public domain. The airport list, the IATA codes, the city names and the coordinates.
//   2. tz-lookup — npm package `tz-lookup` (CC0-1.0), the same packed time-zone polygons the
//      `timezone-boundary-builder` project publishes. It resolves a coordinate to the IANA
//      zone that actually contains it, so an airport in Almaty gets Asia/Almaty and not the
//      country default Asia/Qyzylorda.
//
// WHY tz-lookup AND NOT THE COUNTRY
// A country-level zone is wrong for the whole of Kazakhstan, Uzbekistan, Vietnam, Western
// Australia, the United States outside its eastern zones, and about 30 other places. Because
// the tool's whole value is "what local time will I land", a wrong zone is a wrong answer.
// The polygon lookup is per coordinate, so it is right by construction.
//
// OUTPUT FORMAT (chosen for size)
//   {"tz": [...zone names...], "a": [[iata, name, city, countryCode, lat, lon, tzIndex], ...]}
// The zone list is de-duplicated because the same zone appears on hundreds of rows, and the
// country is stored as its ISO 3166-1 alpha-2 code because the page resolves the name with
// Intl.DisplayNames instead of carrying a second table.
//
// USAGE
//   curl -L -o /tmp/airports.csv https://davidmegginson.github.io/ourairports-data/airports.csv
//   npm i tz-lookup            # or: node -e "require('tz-lookup')" from a project that has it
//   node scripts/gen-airport-data.js /tmp/airports.csv
//
// The build does NOT run this script: `scripts/build.sh` must never need the network, and the
// committed table is what ships.
'use strict';

const fs = require('fs');
const path = require('path');

const CSV = process.argv[2] || '/tmp/airports.csv';
const OUT = path.join(__dirname, '..', 'tools', 'flight-time-calculator', 'airports.json');

// The airport types a traveller or a pilot can actually depart from. Heliports, seaplane
// bases, balloon ports and closed fields are dropped: none of them has an IATA code that a
// flight-time question is about.
const AIRPORT_TYPES = new Set(['airport', 'medium_airport', 'large_airport', 'small_airport']);

function parseCSV(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function main() {
  if (!fs.existsSync(CSV)) {
    console.error('missing ' + CSV + ' — see the header of this file for the download URL');
    process.exit(1);
  }
  let tzLookup;
  try { tzLookup = require('tz-lookup'); }
  catch (e) {
    console.error('tz-lookup is not installed. Run:  npm i tz-lookup');
    process.exit(1);
  }

  const rows = parseCSV(fs.readFileSync(CSV, 'utf8'));
  const head = rows[0];
  const col = Object.fromEntries(head.map((h, i) => [h, i]));

  const zones = [];
  const zoneIndex = new Map();
  const airports = [];

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length !== head.length) continue;
    const iata = (r[col.iata_code] || '').trim();
    if (iata.length !== 3) continue;
    if (!AIRPORT_TYPES.has(r[col.type])) continue;
    const lat = parseFloat(r[col.latitude_deg]);
    const lon = parseFloat(r[col.longitude_deg]);
    if (!isFinite(lat) || !isFinite(lon)) continue;

    // A scheduled-service airport, or any medium/large airport even if OurAirports has not
    // marked it as served. That keeps every regional hub and every general-aviation field
    // that carries an IATA code.
    const scheduled = r[col.scheduled_service] === 'yes';
    if (!scheduled && r[col.type] !== 'medium_airport' && r[col.type] !== 'large_airport') continue;

    const zone = tzLookup(lat, lon) || 'UTC';
    let zi = zoneIndex.get(zone);
    if (zi === undefined) { zi = zones.length; zones.push(zone); zoneIndex.set(zone, zi); }

    airports.push([
      iata,
      (r[col.name] || '').trim(),
      (r[col.municipality] || '').trim(),
      (r[col.iso_country] || '').trim(),
      Math.round(lat * 1000) / 1000,
      Math.round(lon * 1000) / 1000,
      zi,
    ]);
  }

  airports.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });

  const out = {
    meta: {
      source: 'OurAirports (public domain) for the airport list and coordinates; tz-lookup (CC0-1.0) for the IANA time zone of each coordinate',
      generated: new Date().toISOString().slice(0, 10),
      count: airports.length,
    },
    tz: zones,
    a: airports,
  };
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log('[gen-airport-data] ' + airports.length + ' airports, ' + zones.length + ' zones -> ' + OUT +
    ' (' + (fs.statSync(OUT).size / 1024).toFixed(0) + ' KB)');
}

main();
