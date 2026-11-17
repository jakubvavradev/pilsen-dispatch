/**
 * Shared helper functions — geometry, time, formatting, data structures.
 * No dependencies, so it can also be used in a web worker.
 */

export const EARTH_R = 6371008.8;
export const DEG = Math.PI / 180;

/* ============================ GEOMETRY ================================== */

/** Distance between two [lon,lat] points in meters (haversine). */
export function haversine(a, b) {
  const dLat = (b[1] - a[1]) * DEG;
  const dLon = (b[0] - a[0]) * DEG;
  const la1 = a[1] * DEG;
  const la2 = b[1] * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Bearing from A to B in degrees (0 = north, clockwise). */
export function bearing(a, b) {
  const la1 = a[1] * DEG;
  const la2 = b[1] * DEG;
  const dLon = (b[0] - a[0]) * DEG;
  const y = Math.sin(dLon) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLon);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

/** Moves a point by `dist` meters along bearing `brg`. */
export function destination(p, dist, brg) {
  const d = dist / EARTH_R;
  const b = brg * DEG;
  const la1 = p[1] * DEG;
  const lo1 = p[0] * DEG;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
  const lo2 =
    lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [((lo2 / DEG + 540) % 360) - 180, la2 / DEG];
}

/** Local metric projection around a reference point (accurate enough for a city). */
export function makeLocalProjector(ref) {
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * ref[1] * DEG);
  const mPerDegLon = 111412.84 * Math.cos(ref[1] * DEG) - 93.5 * Math.cos(3 * ref[1] * DEG);
  return {
    fwd: (p) => [(p[0] - ref[0]) * mPerDegLon, (p[1] - ref[1]) * mPerDegLat],
    inv: (p) => [ref[0] + p[0] / mPerDegLon, ref[1] + p[1] / mPerDegLat],
  };
}

/** Cumulative lengths along a polyline (in meters). */
export function cumulativeDistances(path) {
  const cum = new Float64Array(path.length);
  for (let i = 1; i < path.length; i++) cum[i] = cum[i - 1] + haversine(path[i - 1], path[i]);
  return cum;
}

/**
 * Point on a polyline at distance `dist` from the start.
 * Returns { position, bearing, index, t }.
 */
export function pointAtDistance(path, cum, dist) {
  const total = cum[cum.length - 1];
  if (!path.length) return { position: [0, 0], bearing: 0, index: 0, t: 0 };
  if (path.length === 1) return { position: path[0], bearing: 0, index: 0, t: 0 };
  const d = Math.max(0, Math.min(total, dist));
  // binary search for the segment
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const segLen = cum[hi] - cum[lo] || 1e-9;
  const t = (d - cum[lo]) / segLen;
  const a = path[lo];
  const b = path[hi];
  return {
    position: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
    bearing: bearing(a, b),
    index: lo,
    t,
  };
}

/** Closest point on a polyline to the given point; returns the distance along the route. */
export function projectOnPath(path, cum, p) {
  let best = { dist: Infinity, along: 0, position: path[0] ?? p, index: 0 };
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const abx = b[0] - a[0];
    const aby = b[1] - a[1];
    const len2 = abx * abx + aby * aby;
    let t = len2 > 0 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const q = [a[0] + abx * t, a[1] + aby * t];
    const d = haversine(p, q);
    if (d < best.dist) {
      best = { dist: d, along: cum[i] + (cum[i + 1] - cum[i]) * t, position: q, index: i };
    }
  }
  return best;
}

/** Smoothing a polyline by inserting points (cubic Catmull-Rom) — nicer curves. */
export function smoothPath(path, subdivisions = 4) {
  if (path.length < 3) return path.slice();
  const out = [];
  const pt = (i) => path[Math.max(0, Math.min(path.length - 1, i))];
  for (let i = 0; i < path.length - 1; i++) {
    const p0 = pt(i - 1);
    const p1 = pt(i);
    const p2 = pt(i + 1);
    const p3 = pt(i + 2);
    for (let s = 0; s < subdivisions; s++) {
      const t = s / subdivisions;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 *
          (2 * p1[0] +
            (-p0[0] + p2[0]) * t +
            (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
            (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 *
          (2 * p1[1] +
            (-p0[1] + p2[1]) * t +
            (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
            (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push(path[path.length - 1]);
  return out;
}

/** Removing consecutive duplicates / microscopic steps. */
export function dedupePath(path, minMeters = 1.5) {
  const out = [];
  for (const p of path) {
    if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    if (!out.length || haversine(out[out.length - 1], p) > minMeters) out.push(p);
  }
  if (out.length === 1 && path.length > 1) out.push(path[path.length - 1]);
  return out;
}

/** Is the point inside the bbox [w,s,e,n]? */
export function inBBox(p, bbox) {
  return p[0] >= bbox[0] && p[0] <= bbox[2] && p[1] >= bbox[1] && p[1] <= bbox[3];
}


/** Is the point inside the ring (ray casting)? The ring is an array of [lon,lat]. */
export function pointInRing(point, ring) {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Is the point inside a GeoJSON Polygon / MultiPolygon?
 * Respects holes (the second and further rings of a polygon).
 */
export function pointInGeometry(point, geometry) {
  if (!geometry) return false;
  const polys = geometry.type === 'MultiPolygon' ? geometry.coordinates : [geometry.coordinates];
  for (const poly of polys) {
    if (!poly.length || !pointInRing(point, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      if (pointInRing(point, poly[h])) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

/** "06:00" → seconds since midnight; empty → null */
export function parseClock(hhmmStr) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmmStr ?? '').trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
}

/* ================================ TIME ================================== */

export const SEC = 1000;

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** "14:32" from Date/ms */
export function hhmm(t) {
  const d = t instanceof Date ? t : new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "14:32:07" */
export function hhmmss(t) {
  const d = t instanceof Date ? t : new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Seconds → "4 min" / "1 h 12 min" / "38 s" */
export function humanDuration(sec) {
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${pad2(m % 60)} min`;
}

/** Seconds → "mm:ss" */
export function mmss(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

/** Delay with +/- sign */
export function signedDelay(sec) {
  const s = Math.round(sec);
  if (Math.abs(s) < 15) return 'ON TIME';
  const sign = s > 0 ? '+' : '−';
  const a = Math.abs(s);
  return a < 60 ? `${sign}${a} s` : `${sign}${Math.floor(a / 60)}:${pad2(a % 60)}`;
}

/** Seconds since midnight for a given timestamp (local time). */
export function secondsOfDay(ts) {
  const d = new Date(ts);
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

/** Timestamp of midnight of the day the ts falls into. */
export function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/* ============================== MATH ==================================== */

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));

/** Linear interpolation of angles along the shortest arc. */
export function lerpAngle(a, b, t) {
  let d = ((b - a + 540) % 360) - 180;
  return (a + d * t + 360) % 360;
}

/** Deterministic pseudo-random generator (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 32-bit string hash. */
export function hashCode(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/* ============================ STRUCTURES ================================ */

/** Binary min-heap. */
export class MinHeap {
  constructor(scoreFn = (x) => x.score) {
    this.items = [];
    this.score = scoreFn;
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.score(a[p]) <= this.score(a[i])) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    if (!a.length) return undefined;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.score(a[l]) < this.score(a[m])) m = l;
        if (r < a.length && this.score(a[r]) < this.score(a[m])) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/** Spatial grid for fast nearest-point lookup. */
export class SpatialIndex {
  constructor(cellDeg = 0.004) {
    this.cell = cellDeg;
    this.map = new Map();
  }
  _key(lon, lat) {
    return `${Math.floor(lon / this.cell)}:${Math.floor(lat / this.cell)}`;
  }
  insert(item, lon, lat) {
    const k = this._key(lon, lat);
    let bucket = this.map.get(k);
    if (!bucket) this.map.set(k, (bucket = []));
    bucket.push(item);
  }
  /** Items within `radiusM` (coarse per-cell filter, exact distance is up to the caller). */
  near(lon, lat, radiusM) {
    const rDeg = radiusM / 92000; // conservative (width is "shorter" than length)
    const span = Math.max(1, Math.ceil(rDeg / this.cell));
    const cx = Math.floor(lon / this.cell);
    const cy = Math.floor(lat / this.cell);
    const out = [];
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const b = this.map.get(`${cx + dx}:${cy + dy}`);
        if (b) out.push(...b);
      }
    }
    return out;
  }
}

/* ============================== MISC ==================================== */

export function throttle(fn, ms) {
  let last = 0;
  let timer = null;
  let pending = null;
  return (...args) => {
    pending = args;
    const now = performance.now();
    if (now - last >= ms) {
      last = now;
      fn(...pending);
    } else if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = performance.now();
        fn(...pending);
      }, ms - (now - last));
    }
  };
}

export function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** Fetch with a timeout and one retry. */
export async function fetchWithTimeout(url, opts = {}, timeoutMs = 15000, retries = 1) {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    // the caller's own signal must not get lost — we chain it to the internal controller,
    // otherwise only the timeout could be cancelled and not the call itself
    const outer = opts.signal;
    const relay = () => ctrl.abort();
    if (outer) {
      if (outer.aborted) ctrl.abort();
      else outer.addEventListener('abort', relay, { once: true });
    }
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      clearTimeout(timer);
      outer?.removeEventListener('abort', relay);
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} @ ${url}`);
      return res;
    } catch (err) {
      clearTimeout(timer);
      outer?.removeEventListener('abort', relay);
      if (attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
}

/** localStorage cache with TTL; silent failure (private mode, full quota). */
export const cache = {
  get(key, maxAgeMs) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const { t, v } = JSON.parse(raw);
      if (maxAgeMs && Date.now() - t > maxAgeMs) return null;
      return v;
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify({ t: Date.now(), v: value }));
      return true;
    } catch {
      return false;
    }
  },
  del(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[c]);
}

/** Shortcut for createElement with a class and HTML content. */
export function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}
