/**
 * OverpassService — POIs from OpenStreetMap
 * =========================================
 * Overpass sends CORS headers, so this source is genuinely live even without
 * a proxy. Responses are cached in localStorage (72 h by default), because POIs
 * barely change over time and Overpass has a rate limit.
 */

import CONFIG from '../config.js';
import bus from '../core/EventBus.js';
import POI_CATEGORIES from '../data/poiPresets.js';
import { cache, fetchWithTimeout } from '../core/utils.js';

const FEED_ID = 'poi';

/**
 * Query Overpass, trying the configured endpoints in turn.
 * Overpass commonly returns 429/504 when overloaded — hence the mirrors.
 */
export async function overpassRequest(query, { signal, timeoutMs = 60000 } = {}) {
  const endpoints = CONFIG.api.overpass.endpoints;
  let lastErr = null;
  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal,
        },
        timeoutMs,
        0,
      );
      return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('no Overpass endpoint responded');
}

export class OverpassService {
  constructor() {
    this.pois = [];
    this.loading = false;
  }

  buildQuery(categories, bbox) {
    const [w, s, e, n] = bbox;
    const box = `(${s},${w},${n},${e})`;
    const body = categories
      .flatMap((c) => c.filters.map((f) => `  ${f}${box};`))
      .join('\n');
    return `[out:json][timeout:${CONFIG.api.overpass.timeoutSec}];\n(\n${body}\n);\nout center tags 3000;`;
  }

  /** @param {string[]} categoryIds  which categories to load (default: all) */
  async load(categoryIds) {
    if (this.loading) return this.pois;
    const cats = POI_CATEGORIES.filter((c) => !categoryIds || categoryIds.includes(c.id));
    if (!cats.length) return [];

    const key = `pilsen.poi.${cats.map((c) => c.id).join('-')}`;
    const cached = cache.get(key, CONFIG.api.overpass.cacheHours * 3600 * 1000);
    if (cached) {
      this.pois = cached;
      bus.emit('poi:update', { pois: cached, source: 'cache' });
      bus.emit('feed:status', { id: FEED_ID, state: 'ok', count: cached.length, detail: 'cache' });
      return cached;
    }

    this.loading = true;
    bus.emit('feed:status', { id: FEED_ID, state: 'load', detail: 'Overpass…' });
    const t0 = performance.now();

    try {
      const json = await overpassRequest(this.buildQuery(cats, CONFIG.city.bbox), {
        timeoutMs: 60000,
      });
      const pois = [];
      for (const elem of json.elements || []) {
        const lon = elem.lon ?? elem.center?.lon;
        const lat = elem.lat ?? elem.center?.lat;
        if (lon == null || lat == null) continue;
        const tags = elem.tags || {};
        const cat = classify(tags, cats);
        if (!cat) continue;
        pois.push({
          id: `${elem.type}/${elem.id}`,
          name: tags.name || tags.operator || cat.label,
          category: cat.id,
          glyph: cat.glyph,
          color: cat.color,
          lon,
          lat,
          position: [lon, lat],
          tags: {
            opening_hours: tags.opening_hours,
            website: tags.website,
            phone: tags.phone,
            street: [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' '),
            kind: tags.shop || tags.amenity || tags.tourism || tags.office || tags.historic,
          },
        });
      }
      this.pois = pois;
      cache.set(key, pois);
      bus.emit('poi:update', { pois, source: 'overpass' });
      bus.emit('feed:status', {
        id: FEED_ID,
        state: 'ok',
        count: pois.length,
        latencyMs: Math.round(performance.now() - t0),
        detail: 'overpass',
      });
      return pois;
    } catch (err) {
      bus.emit('feed:status', { id: FEED_ID, state: 'err', detail: err.message });
      bus.emit('ui:toast', { text: `POI: Overpass failed (${err.message})`, level: 'warn' });
      return [];
    } finally {
      this.loading = false;
    }
  }

  search(query, limit = 12) {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return this.pois
      .filter((p) => p.name.toLowerCase().includes(q))
      .slice(0, limit);
  }
}

function classify(tags, cats) {
  for (const c of cats) {
    for (const f of c.filters) {
      // from the filter we extract the key and the value regex: nwr["amenity"~"^(a|b)$"]
      const m = f.match(/\["([^"]+)"(?:([=~])"([^"]+)")?\]/);
      if (!m) continue;
      const [, key, op, val] = m;
      const v = tags[key];
      if (v == null) continue;
      if (!op) return c;
      if (op === '=' && v === val) return c;
      if (op === '~' && new RegExp(val).test(v)) return c;
    }
  }
  return null;
}

export default OverpassService;
