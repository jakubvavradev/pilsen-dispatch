import test from 'node:test';
import assert from 'node:assert/strict';
import { VehicleInterpolator } from '../src/engine/VehicleInterpolator.js';

test('sampled vehicles are clickable and carry their place on the route', () => {
  const it = new VehicleInterpolator();
  const now = Date.now();
  it.ingest([{ id: 'a', lon: 13.38, lat: 49.745, bearing: 90, timestamp: now }], now);
  it.setPath('a', 1, [[13.379, 49.745], [13.381, 49.745]]);
  const [v] = it.sample(now, { dt: 0 });
  assert.equal(v.__kind, 'vehicle');
  assert.ok(v.shape && v.along > 60 && v.along < 85, String(v.along));
});
