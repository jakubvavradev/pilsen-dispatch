import test from 'node:test';
import assert from 'node:assert/strict';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import vtpbf from 'vt-pbf';
import { cutRings, cutTile, tileXY } from '../src/engine/BuildingCutter.js';

const sq = (x, y, s, ccw = false) => {
  const r = [[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]].map(([a, b]) => ({ x: a, y: b }));
  return ccw ? r.reverse() : r;
};

test('only the building under the footprint goes, with its courtyard', () => {
  const hit = sq(0, 0, 100);
  const yard = sq(40, 40, 10, true);
  const neighbour = sq(200, 0, 50);
  assert.deepEqual(cutRings([hit, yard, neighbour], [sq(10, 10, 20)]), [neighbour]);
});

test('a small part standing inside a large footprint goes too', () => {
  assert.deepEqual(cutRings([sq(33, 41, 3)], [sq(0, 0, 100)]), []);
});

test('a rewritten tile keeps neighbours, properties and other layers', () => {
  const p = [13.3776, 49.7475];
  const [x, y] = tileXY(p).map(Math.floor);
  const [fx, fy] = tileXY(p).map((v, i) => (v - [x, y][i]) * 4096);
  const layer = (name, rings) => ({
    name, version: 2, extent: 4096, length: 1,
    feature: () => ({ id: 7, type: 3, properties: { render_height: 21 }, loadGeometry: () => rings }),
  });
  const buf = vtpbf.fromVectorTileJs({
    layers: { building: layer('building', [sq(Math.round(fx) - 20, Math.round(fy) - 20, 40), sq(100, 100, 30)]), water: layer('water', [sq(0, 0, 9)]) },
  });
  const d = 0.00005;
  const out = new VectorTile(new Pbf(cutTile(buf, x, y, [[[p[0] - d, p[1] - d], [p[0] + d, p[1] - d], [p[0], p[1] + d]]])));
  const f = out.layers.building.feature(0);
  assert.equal(f.properties.render_height, 21);
  assert.equal(f.loadGeometry().length, 1);
  assert.equal(f.loadGeometry()[0][0].x, 100);
  assert.equal(out.layers.water.length, 1);
});
