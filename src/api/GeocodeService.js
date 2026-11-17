/**
 * GeocodeService — place autocomplete
 * ===================================
 * Searches locally first (stops, racks, loaded POIs) — that is instant
 * and the most relevant for dispatch. Only when the local index is not enough,
 * it queries Nominatim (limited to the Pilsen bbox, with debounce and cache).
 */

import CONFIG from '../config.js';
import { cache, fetchWithTimeout, haversine } from '../core/utils.js';

/** "Sady Pětatřicátníků" → "sadypetatricatniku" */
const normName = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

export class GeocodeService {
  /**
   * @param {() => object} getContext  returns { network, bikes, pois }
   */
  constructor(getContext) {
    this.getContext = getContext;
    this.inflight = null;
  }

  /** Local full-text search over stops / racks / POIs. */
  local(query, limit = 8) {
    const q = normName(query);
    if (q.length < 2) return [];
    const { network, bikes, pois } = this.getContext();
    const out = [];

    const push = (name, lon, lat, kind, extra, id) => {
      const score = normName(name).startsWith(q) ? 0 : 1;
      out.push({ name, lon, lat, kind, extra, id, score });
    };

    for (const s of network?.stops ?? []) {
      if (normName(s.name).includes(q)) push(s.name, s.lon, s.lat, 'stop', 'stop', s.id);
    }
    for (const b of bikes ?? []) {
      if (normName(b.name).includes(q)) push(b.name, b.lon, b.lat, 'bike', `${b.bikes} bikes`, b.id);
    }
    for (const p of pois ?? []) {
      if (normName(p.name).includes(q)) push(p.name, p.lon, p.lat, 'poi', p.tags?.kind ?? 'POI', p.id);
      if (out.length > 300) break;
    }

    const center = CONFIG.city.center;
    return out
      .sort(
        (a, b) =>
          a.score - b.score ||
          haversine([a.lon, a.lat], center) - haversine([b.lon, b.lat], center),
      )
      .slice(0, limit);
  }

  /** Nominatim — addresses and everything else. */
  async remote(query, limit = 6) {
    // opened from a file and without our own Nominatim -> local search only
    if (!CONFIG.api.geocode.available || !CONFIG.api.geocode.endpoint) return [];
    const q = query.trim();
    if (q.length < 3) return [];
    const key = `pilsen.geo.${q.toLowerCase()}`;
    const hit = cache.get(key, 7 * 24 * 3600 * 1000);
    if (hit) return hit;

    const [w, s, e, n] = CONFIG.city.bbox;
    const params = new URLSearchParams({
      q,
      format: 'jsonv2',
      limit: String(limit),
      viewbox: `${w},${n},${e},${s}`,
      bounded: '1',
      'accept-language': 'cs',
    });
    if (CONFIG.api.geocode.email) params.set('email', CONFIG.api.geocode.email);

    try {
      const res = await fetchWithTimeout(
        `${CONFIG.api.geocode.endpoint}?${params}`,
        { headers: { Accept: 'application/json' } },
        12000,
        0,
      );
      const json = await res.json();
      const out = json.map((r) => ({
        name: r.name || r.display_name.split(',')[0],
        detail: r.display_name,
        lon: Number(r.lon),
        lat: Number(r.lat),
        kind: 'address',
        extra: r.type,
      }));
      cache.set(key, out);
      return out;
    } catch {
      return [];
    }
  }

  /** Combined result for the autocomplete. */
  async suggest(query, limit = 8) {
    const local = this.local(query, limit);
    if (local.length >= limit) return local;
    const remote = await this.remote(query, limit - local.length);
    return [...local, ...remote];
  }

  /** Reverse geocoding for map clicks — takes the nearest known point. */
  reverseLocal(lon, lat) {
    const { network, bikes, pois } = this.getContext();
    let best = null;
    const consider = (name, plon, plat, kind) => {
      const d = haversine([lon, lat], [plon, plat]);
      if (!best || d < best.d) best = { name, lon: plon, lat: plat, kind, d };
    };
    for (const s of network?.stops ?? []) consider(s.name, s.lon, s.lat, 'stop');
    for (const b of bikes ?? []) consider(b.name, b.lon, b.lat, 'bike');
    for (const p of (pois ?? []).slice(0, 4000)) consider(p.name, p.lon, p.lat, 'poi');
    if (best && best.d < 90) return { name: best.name, lon, lat, kind: best.kind };
    return {
      name: `Point ${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      lon,
      lat,
      kind: 'pin',
    };
  }
}

export default GeocodeService;
