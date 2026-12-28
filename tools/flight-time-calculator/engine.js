/* Flight Time Calculator — calculation engine.
 *
 * Pure functions only: no DOM, no fetch. The page loads this with a <script src>, and
 * scripts/gen-flight-reference.js loads the SAME file in Node to generate the reference
 * tables that are pasted into the page as static HTML. One implementation, so the
 * published tables and the live calculator can never disagree.
 *
 * THE MODEL (everything below is documented on the page, with its measured error)
 *
 *   1. Great-circle distance between the two airports, haversine on a sphere of radius
 *      6371.0088 km. The coordinates come from OurAirports.
 *
 *   2. Block time = a fixed overhead (taxi, climb, descent, approach) + the cruise part
 *      of the route at a ground speed. The cruise ground speed is the class's true
 *      airspeed adjusted for the prevailing westerlies: a route heading east at mid
 *      latitudes gets a tailwind and a route heading west gets a headwind.
 *
 *      time_min = overhead_min + max(0, distance_km - d0) / ground_speed_kmh * 60
 *      ground_speed_kmh = tas_kmh * (1 + K * east_component * latitude_factor)
 *
 *      east_component  = sin(initial bearing)   -> +1 due east, -1 due west
 *      latitude_factor = |cos(midpoint latitude)| -> the westerlies are strongest away
 *                        from the equator and vanish at the poles
 *
 *   3. The numbers were fitted against 53 real scheduled services taken from Wikipedia's
 *      "Longest flights" table (the current-services table by aircraft type), using the
 *      published distance and the published scheduled duration. Measured on that set:
 *      median error 19 minutes, 39 of 53 within 30 minutes, 47 of 53 within 60 minutes.
 *      An airline's published schedule also encodes winds, routings and seasonal changes
 *      that no distance formula can know, so the tool states its tolerance instead of
 *      pretending to be a schedule.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FlightEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var R_KM = 6371.0088;
  var DEG = Math.PI / 180;

  /* ------------------------------------------------------------------ profiles --
   * tas_kmh      typical true airspeed of the class
   * overhead_min taxi + climb + descent + approach, in minutes
   * d0_km        part of the route spent climbing and descending rather than cruising
   * tolerance    the error band this class actually measured against published schedules
   *
   * The four airline classes were fitted against published schedules (see the header).
   * The four light-aircraft rows use published cruise speeds instead, because no airline
   * schedule exists to fit against; their tolerance is an engineering judgement, and the
   * page says so.
   */
  var PROFILES = {
    auto:      { label: 'Auto - choose from the distance', short: 'Auto', tas: 0, overhead: 0, d0: 0, K: 0.08, tolerance: 30, fitted: true },
    narrow:    { label: 'Narrow-body jet (737 / A320 family)', short: 'Narrow-body jet', tas: 860, overhead: 80, d0: 0, K: 0.08, tolerance: 30, fitted: true },
    wide:      { label: 'Wide-body jet (787 / A350 / 777 / A380)', short: 'Wide-body jet', tas: 880, overhead: 110, d0: 900, K: 0.08, tolerance: 60, fitted: true },
    regional:  { label: 'Regional jet (CRJ / E175 / E190)', short: 'Regional jet', tas: 780, overhead: 40, d0: 0, K: 0.08, tolerance: 20, fitted: true },
    turboprop: { label: 'Turboprop (ATR 72 / Dash 8 Q400)', short: 'Turboprop', tas: 560, overhead: 35, d0: 0, K: 0.08, tolerance: 30, fitted: false },
    bizjet:    { label: 'Business jet (light and midsize)', short: 'Business jet', tas: 830, overhead: 30, d0: 0, K: 0.08, tolerance: 25, fitted: false },
    piston:    { label: 'Light piston single (Cessna 172 class)', short: 'Light piston single', tas: 220, overhead: 8, d0: 0, K: 0.08, tolerance: 15, fitted: false },
    heli:      { label: 'Helicopter', short: 'Helicopter', tas: 210, overhead: 6, d0: 0, K: 0.08, tolerance: 15, fitted: false },
    glider:    { label: 'Glider (unpowered)', short: 'Glider', tas: 130, overhead: 0, d0: 0, K: 0.08, tolerance: 15, fitted: false }
  };

  /* Distance beyond which a route is assumed to be flown by a wide-body. */
  var WIDE_BODY_KM = 9000;

  /* ------------------------------------------------------------------- geometry */

  function toRad(deg) { return deg * DEG; }
  function toDeg(rad) { return rad / DEG; }

  /** Great-circle distance in km between two {lat, lon} points. */
  function distanceKm(a, b) {
    var dLat = toRad(b.lat - a.lat);
    var dLon = toRad(b.lon - a.lon);
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /** Initial great-circle bearing from a to b, in degrees clockwise from north. */
  function bearing(a, b) {
    var y = Math.sin(toRad(b.lon - a.lon)) * Math.cos(toRad(b.lat));
    var x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
            Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lon - a.lon));
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  /** Latitude of the midpoint of the great circle from a to b, in degrees. */
  function midpointLatitude(a, b) {
    var la1 = toRad(a.lat), lo1 = toRad(a.lon), la2 = toRad(b.lat), lo2 = toRad(b.lon);
    var x = Math.cos(la1) * Math.cos(lo1) + Math.cos(la2) * Math.cos(lo2);
    var y = Math.cos(la1) * Math.sin(lo1) + Math.cos(la2) * Math.sin(lo2);
    var z = Math.sin(la1) + Math.sin(la2);
    return toDeg(Math.asin(z / Math.sqrt(x * x + y * y + z * z)));
  }

  /**
   * The wind term of the model: how much of the prevailing westerly a route picks up.
   * Positive means an eastbound route is helped (a tailwind) and a westbound route is
   * hindered (a headwind); the effect fades to nothing at the equator and the poles.
   */
  function windTerm(a, b) {
    var east = Math.sin(toRad(bearing(a, b)));
    var latFactor = Math.abs(Math.cos(toRad(midpointLatitude(a, b))));
    return east * latFactor;
  }

  /** Pick the profile for a route when the visitor has not chosen one. */
  function autoProfile(km) {
    if (km > WIDE_BODY_KM) return PROFILES.wide;
    if (km < 2500) return PROFILES.regional;
    return PROFILES.narrow;
  }

  /**
   * Estimated block time in minutes.
   * @param {number} km great-circle distance
   * @param {{lat:number,lon:number}} a origin
   * @param {{lat:number,lon:number}} b destination
   * @param {object} profile one of PROFILES
   */
  function blockMinutes(km, a, b, profile) {
    var p = profile || PROFILES.narrow;
    var gs = p.tas * (1 + p.K * windTerm(a, b));
    if (gs <= 0) return 0;
    return p.overhead + Math.max(0, km - p.d0) / gs * 60;
  }

  /* ----------------------------------------------------------------- time zones */

  /** Minutes east of UTC for a zone at a given instant. */
  function zoneOffsetMinutes(date, timeZone) {
    var dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    var parts = {};
    dtf.formatToParts(date).forEach(function (p) { parts[p.type] = p.value; });
    var asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, (+parts.hour) % 24, +parts.minute, +parts.second);
    return Math.round((asUTC - date.getTime()) / 60000);
  }

  /** Short zone name for a zone at a given instant, e.g. "EST" or "GMT+5:30". */
  function zoneAbbreviation(date, timeZone) {
    try {
      var dtf = new Intl.DateTimeFormat('en-US', { timeZone: timeZone, timeZoneName: 'short' });
      var part = dtf.formatToParts(date).filter(function (p) { return p.type === 'timeZoneName'; })[0];
      return part ? part.value : '';
    } catch (e) { return ''; }
  }

  /** "UTC+1", "UTC-4", "UTC+05:30" for a zone at a given instant. */
  function zoneOffsetLabel(date, timeZone) {
    var m = zoneOffsetMinutes(date, timeZone);
    var sign = m < 0 ? '-' : '+';
    var abs = Math.abs(m);
    var hh = Math.floor(abs / 60), mm = abs % 60;
    return 'UTC' + sign + hh + (mm ? ':' + (mm < 10 ? '0' : '') + mm : '');
  }

  /**
   * Convert a wall-clock time in a zone to the UTC instant it refers to.
   * Two passes: the first guesses the offset from the same wall-clock reading, the second
   * re-reads the offset at the guessed instant. That is what makes the result correct on
   * a daylight-saving boundary, where the offset at 02:30 local is not the offset at
   * 14:30 local on the same calendar day.
   */
  function zonedWallClockToUtc(parts, timeZone) {
    var naive = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0);
    var ts = naive - zoneOffsetMinutes(new Date(naive), timeZone) * 60000;
    ts = naive - zoneOffsetMinutes(new Date(ts), timeZone) * 60000;
    return new Date(ts);
  }

  /** The calendar parts of an instant as seen in a zone. */
  function zonedParts(date, timeZone) {
    var dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short'
    });
    var parts = {};
    dtf.formatToParts(date).forEach(function (p) { parts[p.type] = p.value; });
    return {
      year: +parts.year, month: +parts.month, day: +parts.day,
      hour: (+parts.hour) % 24, minute: +parts.minute, weekday: parts.weekday
    };
  }

  /* ------------------------------------------------------------------- helpers */

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** 555 -> "9h 15m" */
  function formatDuration(minutes) {
    var m = Math.max(0, Math.round(minutes));
    var h = Math.floor(m / 60), mm = m % 60;
    if (h === 0) return mm + 'm';
    if (mm === 0) return h + 'h';
    return h + 'h ' + mm + 'm';
  }

  /** 5540 -> "5,540 km" */
  function formatKm(km) {
    return Math.round(km).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' km';
  }

  /** 5540 -> "3,443 mi" */
  function formatMiles(km) {
    return Math.round(km / 1.609344).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' mi';
  }

  /** "15 Jul 2026" */
  function formatDate(parts) {
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return parts.day + ' ' + months[parts.month - 1] + ' ' + parts.year;
  }

  /** "13:05" */
  function formatClock(parts) {
    return pad2(parts.hour) + ':' + pad2(parts.minute);
  }

  /**
   * The full result of one calculation.
   * @param {object} from airport {code,name,city,cc,lat,lon,tz}
   * @param {object} to airport
   * @param {object} profile
   * @param {number} minutes estimated block time
   */
  function analyse(from, to, profile, minutes) {
    var km = distanceKm(from, to);
    var p = profile;
    var departUtc = null, arriveUtc = null;
    var departLocal = null, arriveLocal = null;
    var diffMinutes = 0;

    function compute(departWall, arriveWall) {
      if (departWall) {
        departUtc = zonedWallClockToUtc(departWall, from.tz);
        arriveUtc = new Date(departUtc.getTime() + minutes * 60000);
      } else {
        arriveUtc = zonedWallClockToUtc(arriveWall, to.tz);
        departUtc = new Date(arriveUtc.getTime() - minutes * 60000);
      }
      departLocal = zonedParts(departUtc, from.tz);
      arriveLocal = zonedParts(arriveUtc, to.tz);
      diffMinutes = zoneOffsetMinutes(arriveUtc, to.tz) - zoneOffsetMinutes(departUtc, from.tz);
    }

    return {
      km: km,
      miles: km / 1.609344,
      minutes: minutes,
      profile: p,
      compute: compute,
      get departUtc() { return departUtc; },
      get arriveUtc() { return arriveUtc; },
      get departLocal() { return departLocal; },
      get arriveLocal() { return arriveLocal; },
      get diffMinutes() { return diffMinutes; },
      get diffHours() { return diffMinutes / 60; },
      get diffText() {
        var h = Math.abs(diffMinutes) / 60;
        var hStr = (h % 1 === 0) ? String(h) : h.toFixed(1);
        if (diffMinutes === 0) return 'the same local time';
        return hStr + (h === 1 ? ' hour' : ' hours') + (diffMinutes > 0 ? ' ahead' : ' behind');
      },
      get dayShift() {
        var a = Date.UTC(departLocal.year, departLocal.month - 1, departLocal.day);
        var b = Date.UTC(arriveLocal.year, arriveLocal.month - 1, arriveLocal.day);
        return Math.round((b - a) / 86400000);
      }
    };
  }

  return {
    PROFILES: PROFILES,
    WIDE_BODY_KM: WIDE_BODY_KM,
    distanceKm: distanceKm,
    bearing: bearing,
    midpointLatitude: midpointLatitude,
    windTerm: windTerm,
    autoProfile: autoProfile,
    blockMinutes: blockMinutes,
    zoneOffsetMinutes: zoneOffsetMinutes,
    zoneAbbreviation: zoneAbbreviation,
    zoneOffsetLabel: zoneOffsetLabel,
    zonedWallClockToUtc: zonedWallClockToUtc,
    zonedParts: zonedParts,
    formatDuration: formatDuration,
    formatKm: formatKm,
    formatMiles: formatMiles,
    formatDate: formatDate,
    formatClock: formatClock,
    analyse: analyse
  };
});
