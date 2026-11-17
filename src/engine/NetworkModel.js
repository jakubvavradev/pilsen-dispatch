/**
 * NetworkModel — network model built from real PMDP data
 * =========================================================
 *
 * Replaces the earlier hand-written skeleton. Input is `PmdpService`:
 *   • stops      → official database (name, coordinates, accessibility,
 *                  list of serving lines and their directions)
 *   • lines      → derived from stops (number, name, traction, night service)
 *   • geometry   → official line routes from `/provoz/linkovevedeni`
 *
 * The model is consumed by the map (drawing tracks and stops), the planner (walking transfers)
 * and the Target Tracker (looking up stop names).
 */

import { SpatialIndex, cumulativeDistances, haversine } from '../core/utils.js';

export class NetworkModel {
  constructor() {
    this.stops = [];
    this.stopById = new Map(); // 'pmdp:<StopId>' → stop
    this.stopByNumericId = new Map(); // StopId → stop
    this.lines = [];
    this.lineById = new Map(); // line number → line
    this.routes = []; // segments for map rendering
    this.index = new SpatialIndex(0.006);
    this.source = 'pmdp';
  }

  /** Fills the model from the PMDP service (after `loadStops()`). */
  setFromPmdp(pmdp) {
    this.stops = pmdp.stops;
    this.stopById = new Map(this.stops.map((s) => [s.id, s]));
    this.stopByNumericId = new Map(this.stops.map((s) => [s.stopId, s]));

    this.lines = [...pmdp.lines.values()].map((l) => ({
      ...l,
      id: l.number,
      label: l.name,
      /** stops the line serves (from the stop database) */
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

  /** Adds the official line geometry (called incrementally as it is downloaded). */
  setLineGeometry(route) {
    const line = this.lineById.get(route.number);
    if (!line) return;
    line.geometry = route;
    line.markers = route.markers;

    // segments for rendering; each carries cumulative distances for vehicle snapping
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

  /** Continuous line polyline for vehicle snapping — assembled from its segments. */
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
