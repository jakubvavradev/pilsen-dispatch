/**
 * RoutingService — pěší a cyklistické trasy po skutečných cestách
 * ===============================================================
 *
 * Do téhle chvíle se chůze a jízda na kole počítaly vzdušnou čarou
 * s koeficientem okliky. Teď je počítá OSRM nad daty OpenStreetMap, takže
 * trasa vede po chodnících, stezkách a ulicích, a délka i čas odpovídají.
 *
 * Používají se veřejné instance OSRM provozované komunitou OSM
 * (`routing.openstreetmap.de`), obě posílají `Access-Control-Allow-Origin: *`:
 *
 *   routed-foot  profil `foot` — chodníky, pěšiny, schody, zkratky parkem
 *   routed-bike  profil `bike` — cyklostezky, ulice, vyhýbá se schodům
 *
 * Dvě různá volání:
 *   `matrix()` — jedním dotazem spočítá vzdálenosti mezi desítkami bodů.
 *                Používá ho plánovač při hledání, aby nemusel na každou
 *                hranu grafu volat server.
 *   `route()`  — vrátí přesnou geometrii jedné trasy. Volá se až na vybraný
 *                itinerář, kvůli vykreslení do mapy.
 *
 * Když služba nedopoví, vrací se `null` a volající spadne zpět na odhad
 * vzdušnou čarou — plánovač tak funguje i bez internetu k OSRM.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import { cache, fetchWithTimeout, haversine } from '../core/utils.js';

const FEED_ID = 'routing';

/** Souřadnice do tvaru, který OSRM čeká: `lon,lat;lon,lat` */
const encode = (points) =>
  points.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');

export class RoutingService {
  constructor() {
    this.base = CONFIG.api.routing.base;
    this.profiles = CONFIG.api.routing.profiles;
    this.available = true;
    /** keš hotových tras: `profil|z|do` → { geometry, distanceM, durationSec } */
    this.routeCache = new Map();
    this.failures = 0;
  }

  endpoint(profile, service, coords, query = '') {
    const p = this.profiles[profile] ?? this.profiles.foot;
    return `${this.base}/${p.router}/${service}/v1/${p.profile}/${coords}${query}`;
  }

  /**
   * Matice vzdáleností a časů mezi body.
   * OSRM zvládne desítky bodů najednou; větší sady se dělí na bloky.
   * @returns {Promise<{distances:number[][], durations:number[][]}|null>}
   */
  async matrix(profile, points) {
    if (!this.available || points.length < 2) return null;
    const limit = CONFIG.api.routing.matrixLimit;

    try {
      if (points.length <= limit) return await this.matrixChunk(profile, points);

      // Body se rozdělí na bloky a matice se poskládá po částech.
      // Pro plánovač je to pořád jen pár dotazů místo tisíců.
      const n = points.length;
      const distances = Array.from({ length: n }, () => new Array(n).fill(null));
      const durations = Array.from({ length: n }, () => new Array(n).fill(null));
      const half = Math.floor(limit / 2);

      for (let i = 0; i < n; i += half) {
        for (let j = 0; j < n; j += half) {
          const rows = points.slice(i, i + half);
          const cols = points.slice(j, j + half);
          const merged = [...rows, ...cols];
          const srcIdx = rows.map((_, k) => k).join(';');
          const dstIdx = cols.map((_, k) => rows.length + k).join(';');
          const res = await this.matrixChunk(profile, merged, srcIdx, dstIdx);
          if (!res) return null;
          for (let a = 0; a < rows.length; a++) {
            for (let b = 0; b < cols.length; b++) {
              distances[i + a][j + b] = res.distances?.[a]?.[b] ?? null;
              durations[i + a][j + b] = res.durations?.[a]?.[b] ?? null;
            }
          }
        }
      }
      return { distances, durations };
    } catch (err) {
      this.reportFailure(err);
      return null;
    }
  }

  async matrixChunk(profile, points, sources, destinations) {
    const q = new URLSearchParams({ annotations: 'duration,distance' });
    if (sources) q.set('sources', sources);
    if (destinations) q.set('destinations', destinations);
    const url = this.endpoint(profile, 'table', encode(points), `?${q}`);

    const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 25000, 1);
    const json = await res.json();
    if (json.code !== 'Ok') throw new Error(`OSRM table: ${json.code}`);
    this.failures = 0;
    bus.emit('feed:status', {
      id: FEED_ID,
      state: 'ok',
      detail: `OSRM ${profile} · matice ${points.length}`,
    });
    return { distances: json.distances, durations: json.durations };
  }

  /**
   * Přesná trasa mezi dvěma (nebo více) body.
   * @returns {Promise<{geometry:Array, distanceM:number, durationSec:number}|null>}
   */
  async route(profile, points) {
    if (!this.available || points.length < 2) return null;
    const key = `${profile}|${encode(points)}`;
    if (this.routeCache.has(key)) return this.routeCache.get(key);

    const stored = cache.get(`pilsen.route.${key}`, 24 * 3600 * 1000);
    if (stored) {
      this.routeCache.set(key, stored);
      return stored;
    }

    try {
      const url = this.endpoint(
        profile,
        'route',
        encode(points),
        '?overview=full&geometries=geojson&steps=false&alternatives=false',
      );
      const res = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, 20000, 1);
      const json = await res.json();
      if (json.code !== 'Ok' || !json.routes?.length) throw new Error(`OSRM route: ${json.code}`);

      const r = json.routes[0];
      const out = {
        geometry: r.geometry.coordinates,
        distanceM: r.distance,
        durationSec: r.duration,
      };
      this.routeCache.set(key, out);
      cache.set(`pilsen.route.${key}`, out);
      this.failures = 0;
      return out;
    } catch (err) {
      this.reportFailure(err);
      return null;
    }
  }

  /** Trasy pro víc úseků najednou, s omezením souběhu. */
  async routeMany(jobs, concurrency = 4) {
    const queue = [...jobs];
    const out = new Map();
    const worker = async () => {
      while (queue.length) {
        const job = queue.shift();
        const r = await this.route(job.profile, job.points);
        if (r) out.set(job.id, r);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return out;
  }

  reportFailure(err) {
    this.failures++;
    bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
    if (this.failures >= 4) {
      // po sérii chyb službu na chvíli vypneme, ať plánovač nečeká na timeouty
      this.available = false;
      bus.emit('ui:toast', {
        text: 'ROUTOVÁNÍ PO ULICÍCH NEDOSTUPNÉ — POČÍTÁM ODHADEM',
        level: 'warn',
      });
      setTimeout(() => {
        this.available = true;
        this.failures = 0;
      }, 120000);
    }
  }

  /** Nouzový odhad, když OSRM nedopoví: vzdušná čára × koeficient okliky. */
  static estimate(a, b, detour) {
    return haversine([a.lon, a.lat], [b.lon, b.lat]) * detour;
  }
}

export default RoutingService;
