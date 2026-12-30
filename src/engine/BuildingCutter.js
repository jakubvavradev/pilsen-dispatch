/**
 * BuildingCutter — removes single buildings from the basemap tiles
 * ================================================================
 *
 * Where a landmark has its own 3D model, the generic extruded block must go.
 * A style filter can't do that: the tiles merge all buildings of the same height
 * into one MultiPolygon, so the filter would hide the neighbours too. Instead the
 * few z14 tiles with landmarks are fetched through a custom protocol and only the
 * polygons that lie under a footprint are left out.
 */

import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import vtpbf from 'vt-pbf';

export const PROTOCOL = 'pilsen-cut';
const ZOOM = 14; // the last zoom level in the tiles; closer views reuse it

export function tileXY([lon, lat], z = ZOOM) {
  const n = 2 ** z;
  const r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

const area = (ring) => {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j].x - ring[i].x) * (ring[i].y + ring[j].y);
  return s;
};

/** Corners, edge points and the middle of a footprint. */
function probes(ring) {
  const c = [ring.reduce((s, p) => s + p.x, 0) / ring.length, ring.reduce((s, p) => s + p.y, 0) / ring.length];
  const out = [c];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    for (let t = 0; t < 1; t += 0.2) {
      const p = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
      out.push(p, [(p[0] + c[0]) / 2, (p[1] + c[1]) / 2]);
    }
  });
  return out;
}

/**
 * Drops the polygons (outer ring + its holes) that touch a footprint.
 * @param {Array<Array<{x:number,y:number}>>} rings  geometry of one tile feature
 * @param {Array<Array<{x:number,y:number}>>} footprints  in the same tile units
 */
export function cutRings(rings, footprints) {
  const out = [];
  const tests = footprints.map((f) => ({ ring: f, probes: probes(f) }));
  let sign = 0;
  let keep = true;
  for (const ring of rings) {
    const a = Math.sign(area(ring));
    sign ||= a; // the first ring is always an outer one
    if (a === sign) {
      keep = !tests.some(
        (t) => t.probes.some((p) => inRing(p, ring)) || ring.some((p) => inRing([p.x, p.y], t.ring)),
      );
    }
    if (keep) out.push(ring);
  }
  return out;
}

/** Rewrites the `building` layer of a tile; other layers stay as they are. */
export function cutTile(buffer, x, y, footprints) {
  const tile = new VectorTile(new Pbf(buffer));
  const layer = tile.layers.building;
  if (!layer) return buffer;
  const local = footprints.map((ring) =>
    ring.map((p) => {
      const [tx, ty] = tileXY(p);
      return { x: (tx - x) * layer.extent, y: (ty - y) * layer.extent };
    }),
  );
  const features = [];
  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const rings = cutRings(f.loadGeometry(), local);
    if (rings.length) features.push({ id: f.id, type: f.type, properties: f.properties, loadGeometry: () => rings });
  }
  const building = {
    name: layer.name, version: layer.version, extent: layer.extent, length: features.length, feature: (i) => features[i],
  };
  return vtpbf.fromVectorTileJs({ layers: { ...tile.layers, building } });
}

/**
 * Registers the protocol and returns `transformRequest` for the map.
 * @param {object} maplibregl
 * @param {Array<Array<[number, number]>>} footprints  lon/lat rings
 */
export function installBuildingCutter(maplibregl, footprints) {
  const tiles = new Set(footprints.flat().map((p) => tileXY(p).map(Math.floor).join('/')));
  const path = new RegExp(`/${ZOOM}/(\\d+)/(\\d+)\\.pbf`);

  maplibregl.addProtocol(PROTOCOL, async (params, abort) => {
    const url = params.url.replace(`${PROTOCOL}://`, '');
    const res = await fetch(url, { signal: abort?.signal });
    if (!res.ok) throw new Error(`tile ${res.status}`);
    const data = await res.arrayBuffer();
    try {
      const [, x, y] = url.match(path);
      const cut = cutTile(data, Number(x), Number(y), footprints);
      return { data: cut === data ? data : cut.slice().buffer };
    } catch (err) {
      console.warn('[landmarks] building cut failed, using the original tile', err);
      return { data };
    }
  });

  return (url, type) => {
    const m = type === 'Tile' && url.match(path);
    return m && tiles.has(`${m[1]}/${m[2]}`) ? { url: `${PROTOCOL}://${url}` } : { url };
  };
}
