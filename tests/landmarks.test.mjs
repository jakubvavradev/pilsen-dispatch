import test from 'node:test';
import assert from 'node:assert/strict';
import { landmarkFootprints, landmarkMeshes } from '../src/engine/Landmarks.js';

test('landmark meshes are finite, on the ground and of the known height', () => {
  const top = {};
  for (const { id, mesh } of landmarkMeshes()) {
    const p = mesh.attributes.positions.value;
    assert.ok(p.every(Number.isFinite), id);
    let min = Infinity;
    top[id] = -Infinity;
    for (let i = 2; i < p.length; i += 3) {
      min = Math.min(min, p[i]);
      top[id] = Math.max(top[id], p[i]);
    }
    assert.ok(min >= 0 && min < 0.2, `${id} floats or sinks: ${min}`);
  }
  assert.ok(Math.abs(top.cathedral - 102.6) < 0.1, String(top.cathedral));
});

test('hidden footprints lie in the city', () => {
  for (const ring of landmarkFootprints()) {
    assert.equal(ring.length, 4);
    for (const [lon, lat] of ring) assert.ok(lon > 13.36 && lon < 13.4 && lat > 49.74 && lat < 49.76);
  }
});
