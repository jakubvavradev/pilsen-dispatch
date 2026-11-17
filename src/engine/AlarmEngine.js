/**
 * AlarmEngine — uživatelské alarmy nad živými daty
 * ================================================
 *
 * Pravidla se vyhodnocují proti tomu, co právě teče z PMDP a Pilsen Bike.
 * Podporované druhy:
 *
 *  DEPARTURE  odjezd ze zastávky — „upozorni mě 5 minut předtím, než pojede
 *             linka 4 ze Sadů Pětatřicátníků". Umí i „až první spoj po 6:00“.
 *  ARRIVAL    vůz se blíží k zastávce — „až bude linka 2 do dvou minut
 *             u Mrakodrapu“ (počítá se z živé polohy a jízdního řádu spoje).
 *  DELAY      linka nabrala zpoždění — „až bude 16 mít přes 5 minut“.
 *  BIKE       stav stanoviště Pilsen Bike — „až se objeví aspoň jedno kolo“,
 *             „až jich tam bude 6“ nebo „až tam bude kolo s dojezdem přes
 *             50 km“. Podmínky se dají kombinovat.
 *             (Stav baterie se neuvádí: kola mají dojezd 100 km, takže
 *             procento nabití a kilometr jsou totéž číslo.)
 *
 * Společné parametry každého alarmu:
 *   afterTime   počítá se až po této hodině (např. „první spoj po 6:00“)
 *   beforeTime  a nejpozději do téhle
 *   onlyFirst   hlídá jen první výskyt po `afterTime`, pak se sám vypne
 *   repeat      'once' = jednorázový, 'always' = opakovaně
 *   cooldownSec kolik sekund mlčet po spuštění (ať to nebubnuje)
 *   days        dny v týdnu, kdy je alarm aktivní (0 = neděle)
 *
 * Alarmy se ukládají do localStorage, takže přežijí reload.
 */

import bus from '../core/EventBus.js';
import state from '../core/State.js';
import { cache, haversine, parseClock, secondsOfDay } from '../core/utils.js';

const STORE_KEY = 'pilsen.alarms.v1';

export const ALARM_KINDS = {
  departure: { label: 'Odjezd ze zastávky', icon: '⏱' },
  arrival: { label: 'Vůz se blíží', icon: '➜' },
  delay: { label: 'Zpoždění linky', icon: '⚠' },
  bike: { label: 'Stav kol na stanovišti', icon: '⚡' },
};

let seq = 1;

/** Výchozí podoba alarmu — UI ji jen doplňuje. */
export function makeAlarm(patch = {}) {
  return {
    id: `al-${Date.now().toString(36)}-${seq++}`,
    kind: 'departure',
    enabled: true,
    label: '',
    // cíl
    stopId: null,
    stopName: '',
    stationId: null,
    stationName: '',
    lineName: '',
    headsign: '',
    // parametry
    leadMin: 5,
    withinMin: 2,
    minDelayMin: 5,
    minBikes: 1,
    minRangeKm: null,
    // časové okno
    afterTime: '',
    beforeTime: '',
    onlyFirst: false,
    repeat: 'always',
    cooldownSec: 300,
    days: [0, 1, 2, 3, 4, 5, 6],
    // stav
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
    /** odjezdy pro zastávky, na které visí alarm */
    this.departureCache = new Map(); // stopId → { at, deps }
    this.timer = null;
    this.load();
  }

  /* ------------------------------ úložiště --------------------------- */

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

  /* ------------------------------- běh ------------------------------- */

  start() {
    bus.on('vehicles:update', () => this.evaluateVehicleAlarms());
    bus.on('bikes:update', () => this.evaluateBikeAlarms());
    // odjezdové tabule pro zastávky s alarmem se tahají zvlášť
    this.timer = setInterval(() => this.refreshDepartures(), 30000);
    this.refreshDepartures();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** Je alarm v tuhle chvíli aktivní (den, časové okno, cooldown)? */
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

  /* --------------------------- odjezdy / příjezdy -------------------- */

  /** Stáhne tabule pro zastávky, na které visí alarm typu departure. */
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
        /* tabule se nepovedla — zkusí se za 30 s znovu */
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
        // „první po 6:00“ — odjezd musí padnout až za tuhle hodinu
        if (after != null && secondsOfDay(d.departureAt + d.delaySec * 1000) < after) return false;
        return true;
      });
      if (!matches.length) continue;

      // nejbližší odpovídající odjezd
      const next = matches
        .map((d) => ({ d, at: d.departureAt + d.delaySec * 1000 }))
        .filter((x) => x.at > now - 30000)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) continue;

      const minsLeft = (next.at - now) / 60000;
      if (minsLeft <= alarm.leadMin && minsLeft > -0.6) {
        const late = next.d.delaySec >= 60 ? ` (zpoždění ${Math.round(next.d.delaySec / 60)} min)` : '';
        this.fire(
          alarm,
          `${alarm.stopName}: linka ${next.d.lineName} → ${next.d.headsign} odjíždí za ${Math.max(0, Math.round(minsLeft))} min${late}`,
          { departure: next.d },
        );
      }
    }
  }

  /* ----------------------- vozidla: příjezd a zpoždění --------------- */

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
            `Linka ${hit.label} (voz ${hit.vehicleNumber}) má zpoždění ${Math.round(hit.delaySec / 60)} min, směr ${hit.headsign}`,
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
          // vůz musí mít hlášenou právě tuhle zastávku jako následující,
          // jinak by alarm spustil i protijedoucí spoj o pár set metrů dál
          const heading = (v.nextStopName ?? '').trim() === stop.name.trim();
          if (!heading) continue;
          const dist = haversine([v.lon, v.lat], [stop.lon, stop.lat]);
          const speed = Math.max(3, v.renderSpeedKmh ?? v.speedKmh ?? 12) / 3.6;
          const etaMin = dist / speed / 60;
          if (etaMin <= alarm.withinMin) {
            this.fire(
              alarm,
              `Linka ${v.label} bude na zastávce ${stop.name} zhruba za ${Math.max(0, Math.round(etaMin))} min (${Math.round(dist)} m)`,
              { vehicle: v, stop },
            );
            break;
          }
        }
      }
    }
  }

  /* ------------------------------- kola ------------------------------ */

  evaluateBikeAlarms() {
    const now = Date.now();
    for (const alarm of this.alarms) {
      if (alarm.kind !== 'bike' || !this.isArmed(alarm, now)) continue;
      const station = state.bikeStations.get(String(alarm.stationId));
      if (!station) continue;

      const list = station.bikeList ?? [];
      // kola, která splní požadavek na baterii i dojezd
      const usable = list.filter(
        (b) => alarm.minRangeKm == null || (b.rangeM ?? 0) / 1000 >= alarm.minRangeKm,
      );

      if (usable.length >= (alarm.minBikes || 1)) {
        const best = usable[0];
        const cond = [];
        if (alarm.minBikes > 1) cond.push(`${usable.length}× kolo`);
        if (alarm.minRangeKm != null) cond.push(`dojezd ≥ ${alarm.minRangeKm} km`);
        this.fire(
          alarm,
          `${station.name}: ${usable.length} kol k dispozici` +
            (best ? ` — nejlepší #${best.label} s dojezdem ${Math.round((best.rangeM ?? 0) / 1000)} km` : '') +
            (cond.length ? ` [${cond.join(', ')}]` : ''),
          { station, bikes: usable },
        );
      }
    }
  }

  /** Lidsky čitelný popis pravidla — do seznamu v panelu. */
  describe(alarm) {
    const win = [];
    if (alarm.afterTime) win.push(`po ${alarm.afterTime}`);
    if (alarm.beforeTime) win.push(`do ${alarm.beforeTime}`);
    if (alarm.onlyFirst) win.push('jen první');
    const suffix = win.length ? ` · ${win.join(', ')}` : '';

    switch (alarm.kind) {
      case 'departure':
        return `${alarm.stopName || 'zastávka'}${alarm.lineName ? ` · linka ${alarm.lineName}` : ''} — ${alarm.leadMin} min před odjezdem${suffix}`;
      case 'arrival':
        return `${alarm.lineName ? `Linka ${alarm.lineName}` : 'Jakýkoli vůz'} do ${alarm.withinMin} min u ${alarm.stopName || 'zastávky'}${suffix}`;
      case 'delay':
        return `${alarm.lineName ? `Linka ${alarm.lineName}` : 'Libovolná linka'} — zpoždění nad ${alarm.minDelayMin} min${suffix}`;
      case 'bike': {
        const parts = [`${alarm.minBikes || 1}× kolo`];
        if (alarm.minRangeKm != null) parts.push(`dojezd ≥ ${alarm.minRangeKm} km`);
        return `${alarm.stationName || 'stanoviště'} — ${parts.join(', ')}${suffix}`;
      }
      default:
        return alarm.label || alarm.kind;
    }
  }
}

export default AlarmEngine;
