/**
 * AlarmEngine — user alarms over live data
 * ========================================
 *
 * Rules are evaluated against what is currently flowing in from PMDP and Pilsen Bike.
 * Supported kinds:
 *
 *  DEPARTURE  departure from a stop — "alert me 5 minutes before line 4
 *             leaves from Sady Pětatřicátníků". Also handles "the first trip after 6:00".
 *  ARRIVAL    vehicle approaching a stop — "when line 2 is within two minutes
 *             of Mrakodrap" (computed from the live position and the trip's timetable).
 *  DELAY      line has picked up a delay — "when 16 is more than 5 minutes late".
 *  BIKE       state of a Pilsen Bike station — "when at least one bike shows up",
 *             "when there are 6 of them" or "when there's a bike with a range over
 *             50 km". Conditions can be combined.
 *             (Battery level is not listed: the bikes have a 100 km range, so
 *             charge percentage and kilometres are the same number.)
 *
 * Common parameters of every alarm:
 *   afterTime   only counts after this time of day (e.g. "first trip after 6:00")
 *   beforeTime  and at the latest until this time
 *   onlyFirst   watches only the first occurrence after `afterTime`, then turns itself off
 *   repeat      'once' = one-off, 'always' = repeating
 *   cooldownSec how many seconds to stay quiet after firing (so it doesn't drum)
 *   days        days of the week when the alarm is active (0 = Sunday)
 *
 * Alarms are stored in localStorage, so they survive a reload.
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import { cache, haversine, parseClock, secondsOfDay } from '../core/utils.js';

const STORE_KEY = 'pilsen.alarms.v1';

export const ALARM_KINDS = {
  departure: { label: 'Departure from stop', icon: '⏱' },
  arrival: { label: 'Vehicle approaching', icon: '➜' },
  delay: { label: 'Line delay', icon: '⚠' },
  bike: { label: 'Bike status at station', icon: '⚡' },
};

let seq = 1;

/** Default shape of an alarm — the UI only fills it in. */
export function makeAlarm(patch = {}) {
  return {
    id: `al-${Date.now().toString(36)}-${seq++}`,
    kind: 'departure',
    enabled: true,
    label: '',
    // target
    stopId: null,
    stopName: '',
    stationId: null,
    stationName: '',
    lineName: '',
    headsign: '',
    // parameters
    leadMin: 5,
    withinMin: 2,
    minDelayMin: 5,
    minBikes: 1,
    minRangeKm: null,
    // time window
    afterTime: '',
    beforeTime: '',
    onlyFirst: false,
    repeat: 'always',
    cooldownSec: 300,
    days: [0, 1, 2, 3, 4, 5, 6],
    // state
    lastFiredAt: 0,
    firedCount: 0,
    ...patch,
  };
}

export class AlarmEngine {
  constructor({ pmdp, bikes }) {
    this.pmdp = pmdp;
    this.bikes = bikes;
    this.alarms = [];
    /** departures for stops that have an alarm attached */
    this.departureCache = new Map(); // stopId → { at, deps }
    this.timer = null;
    this.load();
  }

  /* ------------------------------ storage ---------------------------- */

  load() {
    const stored = cache.get(STORE_KEY);
    this.alarms = Array.isArray(stored) ? stored.map((a) => makeAlarm(a)) : [];
    state.alarms = this.alarms;
  }

  save() {
    cache.set(STORE_KEY, this.alarms);
    state.alarms = this.alarms;
    bus.emit('alarms:changed', { alarms: this.alarms });
  }

  add(patch) {
    const alarm = makeAlarm(patch);
    this.alarms.push(alarm);
    this.save();
    return alarm;
  }

  update(id, patch) {
    const a = this.alarms.find((x) => x.id === id);
    if (!a) return null;
    Object.assign(a, patch);
    this.save();
    return a;
  }

  remove(id) {
    this.alarms = this.alarms.filter((a) => a.id !== id);
    this.save();
  }

  /* ------------------------------- run ------------------------------- */

  start() {
    bus.on('vehicles:update', () => this.evaluateVehicleAlarms());
    bus.on('bikes:update', () => this.evaluateBikeAlarms());
    // departure boards for stops with an alarm are fetched separately
    this.timer = setInterval(() => this.refreshDepartures(), 30000);
    this.refreshDepartures();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Is the alarm active right now (day, time window, cooldown)? */
  isArmed(alarm, now = Date.now()) {
    if (!alarm.enabled) return false;
    const d = new Date(now);
    if (alarm.days?.length && !alarm.days.includes(d.getDay())) return false;

    const sod = secondsOfDay(now);
    const after = parseClock(alarm.afterTime);
    const before = parseClock(alarm.beforeTime);
    if (after != null && sod < after) return false;
    if (before != null && sod > before) return false;

    if (alarm.repeat === 'once' && alarm.firedCount > 0) return false;
    if (alarm.onlyFirst && alarm.firedCount > 0) return false;
    if (now - (alarm.lastFiredAt ?? 0) < alarm.cooldownSec * 1000) return false;
    return true;
  }

  fire(alarm, text, detail = {}) {
    alarm.lastFiredAt = Date.now();
    alarm.firedCount = (alarm.firedCount ?? 0) + 1;
    if (alarm.repeat === 'once' || alarm.onlyFirst) alarm.enabled = false;
    this.save();
    bus.emit('alarm:fired', { alarm, text, detail });
  }

  /* --------------------------- departures / arrivals ----------------- */

  /** Fetches boards for stops that have a departure-type alarm attached. */
  async refreshDepartures() {
    const stopIds = [
      ...new Set(
        this.alarms
          .filter((a) => a.enabled && a.kind === 'departure' && a.stopId != null)
          .map((a) => a.stopId),
      ),
    ];
    for (const stopId of stopIds) {
      const stop = state.network?.stopByNumericId?.get(stopId);
      if (!stop) continue;
      try {
        const deps = await this.pmdp.departures(stop, { maxResults: 12 });
        this.departureCache.set(stopId, { at: Date.now(), deps });
      } catch {
        /* the board failed — will retry in 30 s */
      }
    }
    this.evaluateDepartureAlarms();
  }

  evaluateDepartureAlarms() {
    const now = Date.now();
    for (const alarm of this.alarms) {
      if (alarm.kind !== 'departure' || !this.isArmed(alarm, now)) continue;
      const entry = this.departureCache.get(alarm.stopId);
      if (!entry) continue;

      const after = parseClock(alarm.afterTime);
      const matches = entry.deps.filter((d) => {
        if (alarm.lineName && String(d.lineName) !== String(alarm.lineName)) return false;
        if (alarm.headsign && !String(d.headsign ?? '').includes(alarm.headsign)) return false;
        // "first after 6:00" — the departure must fall after this time
        if (after != null && secondsOfDay(d.departureAt + d.delaySec * 1000) < after) return false;
        return true;
      });
      if (!matches.length) continue;

      // nearest matching departure
      const next = matches
        .map((d) => ({ d, at: d.departureAt + d.delaySec * 1000 }))
        .filter((x) => x.at > now - 30000)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) continue;

      const minsLeft = (next.at - now) / 60000;
      if (minsLeft <= alarm.leadMin && minsLeft > -0.6) {
        const late = next.d.delaySec >= 60 ? ` (delay ${Math.round(next.d.delaySec / 60)} min)` : '';
        this.fire(
          alarm,
          `${alarm.stopName}: line ${next.d.lineName} → ${next.d.headsign} departs in ${Math.max(0, Math.round(minsLeft))} min${late}`,
          { departure: next.d },
        );
      }
    }
  }

  /* ----------------------- vehicles: arrival and delay --------------- */

  evaluateVehicleAlarms() {
    const now = Date.now();
    const vehicles = [...state.vehicles.values()];

    for (const alarm of this.alarms) {
      if (!this.isArmed(alarm, now)) continue;

      if (alarm.kind === 'delay') {
        const hit = vehicles
          .filter((v) => !alarm.lineName || String(v.label) === String(alarm.lineName))
          .filter((v) => (v.delaySec ?? 0) >= alarm.minDelayMin * 60)
          .sort((a, b) => b.delaySec - a.delaySec)[0];
        if (hit) {
          this.fire(
            alarm,
            `Line ${hit.label} (vehicle ${hit.vehicleNumber}) is ${Math.round(hit.delaySec / 60)} min late, heading ${hit.headsign}`,
            { vehicle: hit },
          );
        }
        continue;
      }

      if (alarm.kind === 'arrival') {
        const stop = state.network?.stopByNumericId?.get(alarm.stopId);
        if (!stop) continue;
        const candidates = vehicles.filter(
          (v) => !alarm.lineName || String(v.label) === String(alarm.lineName),
        );
        for (const v of candidates) {
          // the vehicle must report exactly this stop as its next one,
          // otherwise the alarm would also fire for an oncoming trip a few hundred metres away
          const heading = (v.nextStopName ?? '').trim() === stop.name.trim();
          if (!heading) continue;
          const dist = haversine([v.lon, v.lat], [stop.lon, stop.lat]);
          const speed = Math.max(3, v.renderSpeedKmh ?? v.speedKmh ?? 12) / 3.6;
          const etaMin = dist / speed / 60;
          if (etaMin <= alarm.withinMin) {
            this.fire(
              alarm,
              `Line ${v.label} will be at stop ${stop.name} in about ${Math.max(0, Math.round(etaMin))} min (${Math.round(dist)} m)`,
              { vehicle: v, stop },
            );
            break;
          }
        }
      }
    }
  }

  /* ------------------------------- bikes ----------------------------- */

  evaluateBikeAlarms() {
    const now = Date.now();
    for (const alarm of this.alarms) {
      if (alarm.kind !== 'bike' || !this.isArmed(alarm, now)) continue;
      const station = state.bikeStations.get(String(alarm.stationId));
      if (!station) continue;

      const list = station.bikeList ?? [];
      // bikes that meet both the battery and range requirements
      const usable = list.filter(
        (b) => alarm.minRangeKm == null || (b.rangeM ?? 0) / 1000 >= alarm.minRangeKm,
      );

      if (usable.length >= (alarm.minBikes || 1)) {
        const best = usable[0];
        const cond = [];
        if (alarm.minBikes > 1) cond.push(`${usable.length}× bike`);
        if (alarm.minRangeKm != null) cond.push(`range ≥ ${alarm.minRangeKm} km`);
        this.fire(
          alarm,
          `${station.name}: ${usable.length} bikes available` +
            (best ? ` — best #${best.label} with a range of ${Math.round((best.rangeM ?? 0) / 1000)} km` : '') +
            (cond.length ? ` [${cond.join(', ')}]` : ''),
          { station, bikes: usable },
        );
      }
    }
  }

  /** Human-readable description of the rule — for the list in the panel. */
  describe(alarm) {
    const win = [];
    if (alarm.afterTime) win.push(`after ${alarm.afterTime}`);
    if (alarm.beforeTime) win.push(`until ${alarm.beforeTime}`);
    if (alarm.onlyFirst) win.push('first only');
    const suffix = win.length ? ` · ${win.join(', ')}` : '';

    switch (alarm.kind) {
      case 'departure':
        return `${alarm.stopName || 'stop'}${alarm.lineName ? ` · line ${alarm.lineName}` : ''} — ${alarm.leadMin} min before departure${suffix}`;
      case 'arrival':
        return `${alarm.lineName ? `Line ${alarm.lineName}` : 'Any vehicle'} within ${alarm.withinMin} min of ${alarm.stopName || 'stop'}${suffix}`;
      case 'delay':
        return `${alarm.lineName ? `Line ${alarm.lineName}` : 'Any line'} — delay over ${alarm.minDelayMin} min${suffix}`;
      case 'bike': {
        const parts = [`${alarm.minBikes || 1}× bike`];
        if (alarm.minRangeKm != null) parts.push(`range ≥ ${alarm.minRangeKm} km`);
        return `${alarm.stationName || 'station'} — ${parts.join(', ')}${suffix}`;
      }
      default:
        return alarm.label || alarm.kind;
    }
  }
}

export default AlarmEngine;
