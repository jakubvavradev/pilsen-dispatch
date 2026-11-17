/**
 * NetworkModel — síťový model postavený z reálných dat PMDP
 * =========================================================
 *
 * Nahrazuje dřívější ručně psanou kostru. Vstupem je `PmdpService`:
 *   • zastávky   → oficiální databáze (název, souřadnice, bezbariérovost,
 *                  seznam obsluhujících linek a jejich směrů)
 *   • linky      → odvozené ze zastávek (číslo, název, trakce, noční provoz)
 *   • geometrie  → oficiální trasy linek z `/provoz/linkovevedeni`
 *
 * Model konzumuje mapa (vykreslení tratí a zastávek), plánovač (pěší přestupy)
 * i Target Tracker (dohledání jmen zastávek).
 */

import { SpatialIndex, cumulativeDistances, haversine } from '../core/utils.js';

export class NetworkModel {
  constructor() {
    this.stops = [];
    this.stopById = new Map(); // 'pmdp:<StopId>' → stop
    this.stopByNumericId = new Map(); // StopId → stop
    this.lines = [];
    this.lineById = new Map(); // číslo linky → linka
    this.routes = []; // úseky pro vykreslení mapy
    this.index = new SpatialIndex(0.006);
    this.source = 'pmdp';
  }

  /** Naplní model ze služby PMDP (po `loadStops()`). */
  setFromPmdp(pmdp) {
    this.stops = pmdp.stops;
    this.stopById = new Map(this.stops.map((s) => [s.id, s]));
    this.stopByNumericId = new Map(this.stops.map((s) => [s.stopId, s]));

    this.lines = [...pmdp.lines.values()].map((l) => ({
      ...l,
      id: l.number,
      label: l.name,
      /** zastávky, na kterých linka staví (z databáze zastávek) */
      stopIds: [],
      directions: [],
    }));
    this.lineById = new Map(this.lines.map((l) => [l.number, l]));

    for (const stop of this.stops) {
      for (const l of stop.lines) {
        const line = this.lineById.get(l.number);
        if (!line) continue;
        line.stopIds.push(stop.id);
        for (const d of l.directions ?? []) {
          const key = `${d.from}→${d.to}`;
          if (!line.directions.some((x) => x.key === key)) {
            line.directions.push({ key, from: d.from, to: d.to, opposite: d.opposite });
          }
        }
      }
    }

    this.index = new SpatialIndex(0.006);
    for (const s of this.stops) this.index.insert(s, s.lon, s.lat);

    return this;
  }

  /** Doplní oficiální geometrii linky (volá se postupně, jak se stahuje). */
  setLineGeometry(route) {
    const line = this.lineById.get(route.number);
    if (!line) return;
    line.geometry = route;
    line.markers = route.markers;

    // úseky pro vykreslení; každý si nese kumulativní délky kvůli snapu vozidel
    for (const sec of route.sections) {
      this.routes.push({
        id: `${route.number}.${sec.id}`,
        lineNumber: route.number,
        label: route.name,
        mode: route.mode,
        nightLine: route.nightLine,
        path: sec.path,
        cum: cumulativeDistances(sec.path),
        weight: sec.weight,
      });
    }
  }

  /** Spojitá polyline linky pro snap vozidel — sestavená z jejích úseků. */
  lineSections(lineNumber) {
    return this.routes.filter((r) => r.lineNumber === lineNumber);
  }

  nearestStops(lon, lat, radiusM = 700, limit = 12) {
    return this.index
      .near(lon, lat, radiusM)
      .map((s) => ({ stop: s, d: haversine([lon, lat], [s.lon, s.lat]) }))
      .filter((x) => x.d <= radiusM)
      .sort((a, b) => a.d - b.d)
      .slice(0, limit);
  }

  stopByName(name) {
    const n = String(name ?? '').trim().toLowerCase();
    return this.stops.find((s) => s.name.toLowerCase() === n);
  }

  get lineCount() {
    return this.lines.length;
  }
}

export default NetworkModel;
