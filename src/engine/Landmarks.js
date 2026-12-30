/**
 * Landmarks — own simplified 3D models of well-known Pilsen buildings
 * ===================================================================
 *
 * Modelled by hand. Positions, footprints and known heights come from
 * OpenStreetMap (© OpenStreetMap contributors, ODbL); details are simplified.
 * Coordinates are metres east / north of `origin`; colours are darkened so the
 * buildings fit the tactical look of the map.
 *
 * `footprint` (east/north metres) is where the generic extruded building is hidden.
 */

import { MeshBuilder } from './MeshBuilder.js';

const STONE = [96, 104, 100];
const STONE_D = [70, 80, 80];
const SAND = [148, 138, 112];
const SAND_D = [104, 98, 84];
const BRICK = [132, 74, 62];
const SLATE = [34, 48, 56];
const COPPER = [70, 172, 142];
const RED = [186, 62, 58];
const GOLD = [255, 206, 104];
const LIT = [255, 196, 104];
const DIM = [30, 78, 96];
const STEEL = [84, 104, 114];
const GRASS = [26, 104, 62];
const LINE = [170, 226, 200];
const FLOOD = [236, 250, 255];
const BLUE = [38, 74, 150];

/**
 * Row of windows on a wall running along x at the given y.
 * `out` = +1 / −1: which way the wall faces. Every few windows are lit.
 */
function windows(b, x0, x1, y, out, z0, z1, n, { w = 0.5, arch = false, lit = 3 } = {}) {
  const pitch = (x1 - x0) / n;
  const o = [(x0 + x1) / 2, y - out * 5, (z0 + z1) / 2];
  const yy = y + out * 0.06;
  for (let i = 0; i < n; i++) {
    const c = x0 + pitch * (i + 0.5);
    const h = (pitch * w) / 2;
    const color = (i * 7 + Math.round(z0) * 3) % lit === 0 ? LIT : DIM;
    const top = arch ? z1 - h : z1;
    b.quad([c - h, yy, z0], [c + h, yy, z0], [c + h, yy, top], [c - h, yy, top], color, o);
    if (!arch) continue;
    for (let k = 0; k < 6; k++) {
      const p = (a) => [c + h * Math.cos(a), yy, top + h * Math.sin(a)];
      b.tri([c, yy, top], p((k / 6) * Math.PI), p(((k + 1) / 6) * Math.PI), color, o);
    }
  }
}

/** The same on the end wall of a block (wall along y at the given x). */
function endWindows(b, y0, y1, x, out, z0, z1, n, opt) {
  // rotating by ±90° turns "along x" into "along y"
  b.at(x, 0, 90, () => windows(b, y0, y1, 0, -out, z0, z1, n, opt));
}

function cathedral(b) {
  // axis of the nave runs 13° clockwise from east; tower stands at its north-west corner
  b.at(0, 0, -13, () => {
    const y0 = -14;
    const y1 = 12.4;
    b.box(-29, 9, y0, y1, 0, 25, STONE);
    b.roof(-29.4, 10, y0 - 0.5, y1 + 0.5, 25, 43, SLATE, { gable: STONE_D });
    // choir with a polygonal end
    b.box(9, 19, -9, 5, 0, 25, STONE);
    b.prism([[19, -9], [24, -6.5], [26.5, -2], [24, 2.5], [19, 5]], 0, 25, STONE);
    b.roof(8, 26.8, -9.5, 5.5, 25, 38, SLATE, { hip1: 7 });
    for (const [side, y] of [[1, y1], [-1, y0]]) {
      windows(b, -17, 8, y, side, 6, 21, 5, { w: 0.42, arch: true, lit: 2 });
      for (let i = 0; i <= 5; i++) {
        const x = -17 + i * 5;
        b.box(x - 0.6, x + 0.6, Math.min(y, y + side * 2.2), Math.max(y, y + side * 2.2), 0, 17, STONE_D);
        b.box(x - 0.5, x + 0.5, Math.min(y, y + side * 1.2), Math.max(y, y + side * 1.2), 17, 23, STONE_D);
      }
    }
    windows(b, 10, 19, 5, 1, 6, 21, 2, { w: 0.4, arch: true, lit: 2 });
    windows(b, 10, 19, -9, -1, 6, 21, 2, { w: 0.4, arch: true, lit: 2 });
    endWindows(b, -5, 5, -29, -1, 8, 20, 1, { w: 0.5, arch: true, lit: 1 });
    // ridge turret
    b.lathe(-4, -0.8, [[1, 41], [1, 46], [1.4, 46.2, COPPER], [0, 53, COPPER]], STONE_D, 8);
    // Chapel at the south side
    b.box(1, 9, -18, -14, 0, 11, STONE_D);
    b.roof(0.6, 9.4, -18.4, -13, 11, 16, SLATE, { hip0: 2, hip1: 2 });
  });
  b.at(-24.5, 13.2, -12.4, () => {
    // tower: 102.6 m, the tallest church tower in the country
    b.box(-4.9, 4.9, -4.7, 4.7, 0, 55, STONE);
    for (const z of [19, 32, 44]) b.box(-5.2, 5.2, -5, 5, z, z + 0.7, STONE_D);
    for (const s of [1, -1]) {
      windows(b, -3.2, 3.2, s * 4.7, s, 34, 42, 2, { w: 0.45, arch: true, lit: 2 });
      endWindows(b, -3.2, 3.2, s * 4.9, s, 34, 42, 2, { w: 0.45, arch: true, lit: 2 });
      // clock faces
      windows(b, -1.8, 1.8, s * 4.75, s, 46.5, 50.1, 1, { w: 1, lit: 1 });
      endWindows(b, -1.8, 1.8, s * 4.95, s, 46.5, 50.1, 1, { w: 1, lit: 1 });
    }
    b.box(-5.6, 5.6, -5.4, 5.4, 54, 56.6, STONE_D);
    b.lathe(0, 0, [[5, 56.6], [3.2, 63], [1.5, 80], [0.35, 100], [0, 102.6, GOLD]], COPPER, 8, 0.5);
    for (const [x, y] of [[4.6, 4.4], [-4.6, 4.4], [4.6, -4.4], [-4.6, -4.4]]) {
      b.lathe(x, y, [[0.8, 56.6], [0.8, 58], [0, 63]], COPPER, 6);
    }
  });
}

function synagogue(b) {
  b.at(0, 0, -16.3, () => {
    b.box(-24, 28, -9, 9, 0, 22, BRICK);
    b.roof(-24.5, 28.6, -9.6, 9.6, 22, 33, SLATE, { gable: BRICK });
    for (const s of [1, -1]) {
      const y = s * 14.8;
      b.box(-22, 26, Math.min(s * 9, y), Math.max(s * 9, y), 0, 14, SAND);
      b.quad([-22, y, 14], [26, y, 14], [26, s * 9, 17], [-22, s * 9, 17], SLATE, [0, 0, 5]);
      windows(b, -20, 24, y, s, 2.5, 6, 9, { arch: true, lit: 4 });
      windows(b, -20, 24, y, s, 7.5, 12.5, 9, { arch: true, lit: 3 });
      windows(b, -22, 24, s * 9, s, 17.8, 21, 9, { arch: true, lit: 3 });
    }
    // east front between the towers
    b.box(28, 30.4, -10, 10, 0, 21, SAND);
    b.roof(28, 30.5, -10, 10, 21, 30, BRICK, { gable: BRICK });
    endWindows(b, -7.5, 7.5, 30.4, 1, 1, 6, 3, { arch: true, lit: 1 });
    endWindows(b, -7.5, 7.5, 30.4, 1, 9, 16.5, 5, { arch: true, w: 0.6, lit: 2 });
    b.lathe(29.4, 0, [[0.9, 29.5], [0.9, 32.5], [0, 34.5, GOLD]], SAND, 8);
  });
  for (const [x, y] of [[30.5, 7.2], [21.7, -22.9]]) {
    b.at(x, y, -16.3, () => {
      b.box(-3.2, 3.2, -3.2, 3.2, 0, 26, SAND);
      b.box(-3.5, 3.5, -3.5, 3.5, 25, 26.2, SAND_D);
      for (const s of [1, -1]) {
        endWindows(b, -2, 2, s * 3.2, s, 9, 17, 1, { arch: true, lit: 2 });
        windows(b, -2, 2, s * 3.2, s, 19.5, 24, 2, { arch: true, lit: 2 });
      }
      b.lathe(0, 0, [[3, 26.2], [2.8, 35], [3.4, 35.4, SAND], [3.4, 36, SAND],
        [2.5, 36.2, RED], [3.3, 38, RED], [3.1, 40, RED], [1.6, 42, RED], [0.35, 43.2, RED], [0.12, 43.5, GOLD], [0.1, 46.5, GOLD]], BRICK, 8, 0.5);
      b.box(-0.6, 0.6, -0.1, 0.1, 46, 47.2, GOLD);
    });
  }
}

function townHall(b) {
  b.at(0, 0, -9.9, () => {
    const W = 20.9;
    b.box(0, W, 0, 27, 0, 21, STONE, SLATE);
    b.box(-0.3, W + 0.3, -0.4, 27, 5.4, 5.9, STONE_D);
    b.box(-0.6, W + 0.6, -0.7, 27.4, 20.6, 21.6, SAND_D);
    windows(b, 1, W - 1, 0, -1, 1, 4, 5, { w: 0.4, lit: 3 });
    windows(b, 1, W - 1, 0, -1, 7.2, 10.8, 5, { w: 0.42, lit: 2 });
    windows(b, 1, W - 1, 0, -1, 12.6, 15, 5, { w: 0.4, lit: 3 });
    windows(b, 1, W - 1, 0, -1, 16.8, 19.2, 5, { w: 0.4, lit: 4 });
    // brick attic with the clock and three stepped gables
    b.box(0.2, W - 0.2, 0.2, 4, 21.6, 26, BRICK);
    b.box(-0.1, W + 0.1, -0.1, 4.2, 26, 26.5, SAND_D);
    windows(b, W / 2 - 1.3, W / 2 + 1.3, 0.2, -1, 22.4, 25, 1, { w: 1, lit: 1 });
    for (const c of [3.4, W / 2, W - 3.4]) {
      b.box(c - 2.6, c + 2.6, 0.3, 1.4, 26.5, 28.4, BRICK);
      b.box(c - 1.7, c + 1.7, 0.3, 1.4, 28.4, 29.8, BRICK);
      b.box(c - 0.8, c + 0.8, 0.3, 1.4, 29.8, 31, BRICK);
      for (const d of [-2.3, 2.3]) b.lathe(c + d, 0.85, [[0.25, 28.4], [0, 31, GOLD]], SAND, 6);
    }
    b.roof(0.4, W - 0.4, 3, 27, 21.6, 30, RED, { hip0: 5, hip1: 5 });
    b.lathe(W / 2, 8, [[1.3, 27], [1.3, 32.5], [1.8, 32.8, COPPER], [1.5, 34.4, COPPER], [0.3, 35.4, COPPER], [0.1, 38.5, GOLD]], SAND, 8);
    // rear wing towards the courtyard
    b.box(0, 9.5, 27, 60, 0, 14, STONE_D, SLATE);
    b.at(4.75, 43.5, 90, () => b.roof(-16.5, 16.5, -5, 5, 14, 19, RED));
  });
}

function theatre(b) {
  // symmetrical about its axis; the main front with the portico faces west
  b.at(0, 0, 24, () => {
    b.at(0, -16, 0, () => {
      b.box(-5, 39, -17, 17, 0, 14, SAND, SLATE);
      b.box(-5.4, 39.4, -17.4, 17.4, 13.4, 14.4, SAND_D);
      b.box(-5.2, 39.2, -17.2, 17.2, 0, 4.5, SAND_D);
      for (const s of [1, -1]) windows(b, -3, 37, s * 17, s, 6.5, 11, 10, { arch: true, w: 0.4, lit: 3 });
      // front block with a pediment
      b.box(-13.4, 0, -11.9, 11.9, 0, 18, SAND, SLATE);
      b.box(-13.8, 0, -12.3, 12.3, 17.2, 18.2, SAND_D);
      endWindows(b, -9.5, 9.5, -13.4, -1, 7.5, 13.5, 3, { arch: true, w: 0.55, lit: 1 });
      b.roof(-13.6, 12, -9.5, 9.5, 18.2, 23.5, COPPER, { gable: SAND });
      for (const s of [1, -1]) b.lathe(-12, s * 10.6, [[1.1, 18.2], [1.1, 19.4], [0.5, 21], [0, 22.4]], SAND, 6);
      b.lathe(-12.8, 0, [[0.7, 23], [0.7, 24.6], [0, 26.6, GOLD]], SAND, 6);
      // portico with a balcony
      b.box(-19, -13.4, -6.6, 6.6, 5.4, 6.4, SAND);
      b.box(-19, -18.7, -6.6, 6.6, 6.4, 7.3, SAND_D);
      for (const y of [-6, -2.2, 2.2, 6]) b.lathe(-18.4, y, [[0.45, 0], [0.38, 5.4]], SAND, 8);
      endWindows(b, -6, 6, -13.4, -1, 0.4, 4.6, 3, { w: 0.6, lit: 1 });
      // auditorium dome-like roof and the fly tower above the stage
      b.roof(2, 18, -13, 13, 14.4, 20, COPPER, { hip0: 5, hip1: 3 });
      b.box(18, 34, -11, 11, 14.4, 24, SAND_D);
      b.roof(17.6, 34.4, -11.4, 11.4, 24, 28, COPPER, { hip0: 6, hip1: 6 });
      b.box(39, 52, -14.5, 14.5, 0, 11, SAND, SLATE);
      endWindows(b, -13, 13, 52, 1, 4, 8, 6, { w: 0.45, lit: 3 });
    });
  });
}

function station(b) {
  b.at(0, 0, 23, () => {
    const dome = (x, y, r, z, h, color = COPPER) => {
      const prof = [[r, z]];
      for (let i = 1; i <= 7; i++) {
        const a = (i / 7) * (Math.PI / 2);
        prof.push([r * Math.cos(a) + 0.02, z + h * Math.sin(a)]);
      }
      b.lathe(x, y, [...prof, [0.4, z + h + 0.2], [0.4, z + h + 2, SAND], [0, z + h + 5, GOLD]], color, 16);
    };
    b.box(-46, 43, -19.5, 18.5, 0, 6, SAND_D, SLATE);
    b.box(-40, 37, -12, 12, 6, 13, SAND, SLATE);
    b.box(-40.4, 37.4, -12.4, 12.4, 12.6, 13.4, SAND_D);
    // central hall with the large dome, two domed pavilions beside it
    b.box(-15, 12, -14, 14, 6, 20, SAND, SLATE);
    b.box(-15.5, 12.5, -14.5, 14.5, 19.4, 20.4, SAND_D);
    dome(-1.5, 0, 12.5, 20.4, 13);
    for (const x of [-25, 22]) {
      b.box(x - 5, x + 5, -13.5, 13.5, 6, 16.5, SAND, SLATE);
      b.box(x - 5.3, x + 5.3, -13.8, 13.8, 16, 16.8, SAND_D);
      dome(x, 8, 4.4, 16.8, 5.5);
      dome(x, -8, 4.4, 16.8, 5.5);
    }
    for (const s of [1, -1]) {
      windows(b, -13, 10, s * 14, s, 8.5, 17.5, 3, { arch: true, w: 0.7, lit: 1 });
      windows(b, -39, -31, s * 12, s, 8, 11.5, 3, { w: 0.45, lit: 2 });
      windows(b, 28, 36, s * 12, s, 8, 11.5, 3, { w: 0.45, lit: 2 });
      for (const x of [-25, 22]) windows(b, x - 4, x + 4, s * 13.5, s, 8.5, 14, 2, { arch: true, w: 0.5, lit: 2 });
      windows(b, -44, 41, s * (s > 0 ? 18.5 : 19.5), s, 1, 4.5, 20, { w: 0.55, lit: 3 });
    }
  });
}

function breweryGate(b) {
  // double-arched jubilee gate of the Pilsner Urquell brewery
  b.at(3.5, -1.9, -29.8, () => {
    const D = 1.75;
    const arch = (c, r, spring, top) => {
      for (let i = 0; i < 12; i++) {
        const p = (a) => [c + r * Math.cos(a), spring + r * Math.sin(a)];
        const [x0, z0] = p((i / 12) * Math.PI);
        const [x1, z1] = p(((i + 1) / 12) * Math.PI);
        for (const y of [D, -D]) b.quad([x0, y, z0], [x1, y, z1], [x1, y, top], [x0, y, top], SAND, [c, 0, top]);
        b.quad([x0, D, z0], [x1, D, z1], [x1, -D, z1], [x0, -D, z0], SAND_D, [c, 0, top + 9]);
      }
    };
    for (const [x0, x1] of [[-8.2, -5.4], [-0.7, 0.7], [5.4, 8.2]]) b.box(x0, x1, -D - 0.2, D + 0.2, 0, 9.2, SAND);
    arch(-3.05, 2.35, 5.4, 9.2);
    arch(3.05, 2.35, 5.4, 9.2);
    b.box(-8.4, 8.4, -D - 0.3, D + 0.3, 9.2, 10, SAND_D);
    b.box(-7.6, 7.6, -D, D, 10, 12, SAND);
    b.box(-7.9, 7.9, -D - 0.2, D + 0.2, 12, 12.4, SAND_D);
    for (const s of [1, -1]) {
      windows(b, -6, 6, s * D, s, 10.6, 11.5, 2, { w: 0.8, lit: 1 });
      b.lathe(s * 7, 0, [[0.7, 12.4], [0.8, 13.6], [0.3, 14.2], [0.9, 15, GOLD], [0, 15.4, GOLD]], SAND_D, 8);
    }
    b.lathe(0, 0, [[1.6, 12.4], [1.3, 14.6], [0.6, 16], [0.15, 16.4], [0.12, 18.4], [0.45, 18.8, GOLD], [0, 19.3, GOLD]], SAND_D, 8);
  });
  // gatehouse next to it
  b.at(-6, 3, 57, () => {
    b.box(-6, 6, -2.4, 2.4, 0, 7.5, SAND);
    b.roof(-6.4, 6.4, -2.8, 2.8, 7.5, 10.5, RED, { hip0: 2.5, hip1: 2.5 });
    for (const s of [1, -1]) windows(b, -5, 5, s * 2.4, s, 3, 5.5, 4, { w: 0.4, lit: 2 });
  });
}

function stadium(b) {
  // three connected stands: outer edge ↔ inner edge (from the footprint)
  const outer = [[-81.4, -20.5], [0, 0], [7.4, 12.2], [-1.7, 48.9], [-23.8, 138.2], [-36.2, 145.5], [-117.5, 125.4]];
  const inner = [[-85.1, -5.4], [-9.6, 12.9], [-8.5, 14.7], [-17.6, 51.2], [-36.9, 128.5], [-38.6, 129.5], [-113.9, 110.8]];
  const west = [
    [[-106.6, -8.2], [-121.7, 22.0], [-139.5, 75.1], [-140.1, 103.4]],
    [[-93.6, -2.8], [-106.6, 20.8], [-120.7, 77.8], [-122.0, 102.5]],
  ];
  const stand = (out, inn, rows) => {
    for (let i = 0; i < out.length - 1; i++) {
      const [a, c] = [out[i], out[i + 1]];
      const [d, e] = [inn[i], inn[i + 1]];
      const mid = [(a[0] + c[0] + d[0] + e[0]) / 4, (a[1] + c[1] + d[1] + e[1]) / 4];
      const low = [...mid, -20];
      const mix = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      b.quad([...a, 0], [...c, 0], [...c, 12], [...a, 12], BLUE, [...mid, 6]);
      // terraces rising outwards, in alternating rows
      for (let r = 0; r < rows; r++) {
        const t0 = r / rows;
        const t1 = (r + 1) / rows;
        const z0 = 1.2 + 8.3 * t0;
        const z1 = 1.2 + 8.3 * t1;
        b.quad([...mix(d, a, t0), z1], [...mix(e, c, t0), z1], [...mix(e, c, t1), z1], [...mix(d, a, t1), z1], r % 2 ? RED : BLUE, low);
        b.quad([...mix(d, a, t0), z0], [...mix(e, c, t0), z0], [...mix(e, c, t0), z1], [...mix(d, a, t0), z1], SLATE, [...a, z0]);
      }
      // roof over the outer part of the stand
      const r0 = mix(d, a, 0.18);
      const r1 = mix(e, c, 0.18);
      b.quad([...a, 12.2], [...c, 12.2], [...r1, 14], [...r0, 14], STEEL, low);
      b.quad([...r0, 13.3], [...r1, 13.3], [...r1, 14], [...r0, 14], FLOOD, [...a, 13]);
    }
    for (const [p, q] of [[out[0], inn[0]], [out.at(-1), inn.at(-1)]]) {
      b.quad([...p, 0], [...q, 0], [...q, 1.2], [...p, 12], BLUE, [-61.8, 61.9, 5]);
    }
  };
  stand(outer, inner, 8);
  stand(west[0], west[1], 6);

  // pitch 105 × 68 m
  b.at(-61.8, 61.9, 103.3, () => {
    const under = [0, 0, -9];
    for (let i = 0; i < 10; i++) {
      const x = -52.5 + i * 10.5;
      b.quad([x, -34, 0.15], [x + 10.5, -34, 0.15], [x + 10.5, 34, 0.15], [x, 34, 0.15], i % 2 ? GRASS : [22, 88, 54], under);
    }
    const line = (x0, x1, y0, y1) => b.quad([x0, y0, 0.3], [x1, y0, 0.3], [x1, y1, 0.3], [x0, y1, 0.3], LINE, under);
    const w = 0.18;
    const rect = (x0, x1, y0, y1) => {
      line(x0, x1, y0 - w, y0 + w);
      line(x0, x1, y1 - w, y1 + w);
      line(x0 - w, x0 + w, y0, y1);
      line(x1 - w, x1 + w, y0, y1);
    };
    rect(-52.5, 52.5, -34, 34);
    line(-w, w, -34, 34);
    rect(36, 52.5, -20.16, 20.16);
    rect(-52.5, -36, -20.16, 20.16);
    for (let i = 0; i < 28; i++) {
      const p = (k, r) => [r * Math.cos((k / 28) * Math.PI * 2), r * Math.sin((k / 28) * Math.PI * 2), 0.3];
      b.quad(p(i, 9), p(i + 1, 9), p(i + 1, 9.35), p(i, 9.35), LINE, under);
    }
  });

  // floodlight masts in the corners, panels turned to the centre
  for (const [x, y] of [[8, 5], [-30, 148], [-124, 124], [-90, -22]]) {
    const deg = (Math.atan2(61.9 - y, -61.8 - x) * 180) / Math.PI;
    b.at(x, y, deg, () => {
      b.lathe(0, 0, [[0.8, 0], [0.45, 36]], STEEL, 6);
      b.box(-0.4, 0.4, -4, 4, 35, 41, STEEL);
      b.box(0.4, 0.55, -3.7, 3.7, 35.3, 40.7, FLOOD);
    });
  }
}

const rect = (cx, cy, deg, w, h) => {
  const r = (deg * Math.PI) / 180;
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [
    cx + (x * Math.cos(r) - y * Math.sin(r)) / 2,
    cy + (x * Math.sin(r) + y * Math.cos(r)) / 2,
  ]);
};

export const LANDMARKS = [
  { id: 'cathedral', name: 'Cathedral of St. Bartholomew', origin: [13.377625, 49.747469], make: cathedral, footprint: [rect(-4, 1.5, -13, 52, 22)] },
  { id: 'synagogue', name: 'Great Synagogue', origin: [13.372716, 49.746704], make: synagogue, footprint: [rect(2, -1, -16, 48, 24)] },
  { id: 'townhall', name: 'Town Hall', origin: [13.3775588, 49.7481033], make: townHall, footprint: [rect(12, 12, -9.9, 14, 18)] },
  { id: 'theatre', name: 'J. K. Tyl Theatre', origin: [13.3731664, 49.7455439], make: theatre, footprint: [rect(22, -7, 24, 44, 20)] },
  { id: 'station', name: 'Main railway station', origin: [13.388292, 49.743343], make: station, footprint: [rect(-1, -1, 23, 70, 24)] },
  { id: 'brewery', name: 'Pilsner Urquell brewery gate', origin: [13.387221, 49.746786], make: breweryGate, footprint: [rect(3.5, -1.9, -29.8, 12, 1.5), rect(-6, 3, 57, 8, 3)] },
  {
    id: 'stadium', name: 'Doosan Arena', origin: [13.386094, 49.7494558], make: stadium,
    footprint: [rect(-42, 0, 14, 66, 6), rect(-14, 68, 103.3, 90, 6), rect(-76, 128, 14, 66, 6), rect(-124, 50, 103.3, 60, 5)],
  },
];

const M_LAT = 111320;
const toLngLat = ([lon, lat], [x, y]) => [lon + x / (M_LAT * Math.cos((lat * Math.PI) / 180)), lat + y / M_LAT];

/** Lon/lat rings under which the generic buildings are left out of the basemap. */
export function landmarkFootprints() {
  return LANDMARKS.flatMap((l) => l.footprint.map((ring) => ring.map((p) => toLngLat(l.origin, p))));
}

let built = null;
/** @returns {Array<{id:string,name:string,origin:number[],mesh:object}>} */
export function landmarkMeshes() {
  built ??= LANDMARKS.map(({ id, name, origin, make }) => {
    const b = new MeshBuilder();
    make(b);
    return { id, name, origin, mesh: b.build() };
  });
  return built;
}
