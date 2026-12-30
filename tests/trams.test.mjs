import test from 'node:test';
import assert from 'node:assert/strict';
import { tramType } from '../src/data/tramFleet.js';
import { TRAM_MODELS, buildTramInstances, sectionLayout, tramMeshes } from '../src/engine/TramModels.js';
import { cumulativeDistances, haversine } from '../src/core/utils.js';

test('feed numbers map to vehicle types', () => {
  const id = (n) => tramType(n)?.id ?? null;
  assert.equal(id('1295'), 'kt8');
  assert.equal(id('1329'), 't3plf');
  assert.equal(id('1347'), 'vario');
  assert.equal(id('1366'), 'vario22');
  assert.equal(id('1369'), 'evo2');
  assert.equal(id('1406'), 't40');
  assert.equal(id('406'), 't40');
  assert.equal(id('1407'), null);
  assert.equal(id('2347'), null); // a trolleybus number must not match
  assert.equal(id(undefined), null);
});

test('sections add up to the real length', () => {
  for (const [name, spec] of Object.entries(TRAM_MODELS)) {
    const { total, sections } = sectionLayout({ model: name, cars: 1 });
    const ends = sections[0].center + sections[0].half - (sections.at(-1).center - sections.at(-1).half);
    assert.ok(Math.abs(ends - total) < 0.05, `${name}: ${ends} vs ${total}`);
    assert.equal(spec.doors.length, spec.sections.length);
    assert.equal(spec.bogies.length, spec.sections.length);
  }
});

test('meshes are finite and keep the vehicle size', () => {
  for (const [name, spec] of Object.entries(TRAM_MODELS)) {
    for (const part of tramMeshes(name)) {
      for (const mesh of Object.values(part)) {
        const p = mesh.attributes.positions.value;
        assert.ok(p.length > 0 && p.every(Number.isFinite), name);
        for (let i = 1; i < p.length; i += 3) assert.ok(Math.abs(p[i]) <= spec.width / 2 + 0.01, name);
      }
    }
  }
});

const O = [13.38, 49.745];
const mLon = 111320 * Math.cos((O[1] * Math.PI) / 180);
const P = (x, y) => [O[0] + x / mLon, O[1] + y / 111320];
const opts = { scale: 1, colorFor: () => [255, 0, 0], selectedId: null };

test('an articulated tram bends along the track', () => {
  const path = [];
  for (let a = 0; a <= 90; a += 3) {
    const r = (a * Math.PI) / 180;
    path.push(P(25 * Math.sin(r), 25 - 25 * Math.cos(r)));
  }
  const cum = cumulativeDistances(path);
  const v = { id: 'a', mode: 'tram', vehicleNumber: '1390', lon: path[15][0], lat: path[15][1], bearing: 45, shape: { path, cum }, along: cum.at(-1) / 2 };
  const { groups, rest } = buildTramInstances([v], opts);
  assert.equal(rest.length, 0);
  const yaw = groups.map((g) => g.items[0].yaw);
  assert.ok(yaw[0] > yaw[1] + 10 && yaw[1] > yaw[2] + 10, yaw.join());
});

test('without a route it stays straight and heads the right way', () => {
  const v = { id: 'a', mode: 'tram', vehicleNumber: '1295', lon: O[0], lat: O[1], bearing: 90 };
  const { groups } = buildTramInstances([v], opts);
  for (const g of groups) assert.ok(Math.abs(g.items[0].yaw) < 0.01);
  assert.ok(groups[0].items[0].position[0] > groups[2].items[0].position[0]); // front is east
  const d = haversine(groups[0].items[0].position, groups[2].items[0].position);
  assert.ok(Math.abs(d - 19.9) < 0.2, String(d));
});

test('coupled cars give two instances, unknown vehicles fall through', () => {
  const base = { lon: O[0], lat: O[1], bearing: 0 };
  const { groups, rest } = buildTramInstances(
    [{ ...base, id: 'a', mode: 'tram', vehicleNumber: '1329' }, { ...base, id: 'b', mode: 'bus', vehicleNumber: '3604' }, { ...base, id: 'c', mode: 'tram', vehicleNumber: '1187' }],
    opts,
  );
  assert.equal(groups[0].items.length, 2);
  assert.deepEqual(rest.map((v) => v.id), ['b', 'c']);
});
