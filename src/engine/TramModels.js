/**
 * TramModels — own 3D models of the tram types that run in Pilsen
 * ===============================================================
 *
 * Every type is described by its real length, body sections, doors, bogies and
 * nose shape, and is lofted into meshes once at start-up. A body section is a
 * separate instance, so articulated trams bend on the track in curves.
 *
 *     +x = forward,  +y = left,  z = height above the rail   (metres)
 *
 * Each section has two meshes: `tint` (paint, multiplied by the line colour,
 * the delay warning or the selection) and `fixed` (glass, lamps, chassis).
 */

import { MeshBuilder } from './MeshBuilder.js';
import { tramType } from '../data/tramFleet.js';
import { clamp, pointAtDistance } from '../core/utils.js';

const DEG = Math.PI / 180;

const PAINT = [255, 255, 255];
const PAINT_DARK = [118, 118, 124];
const GLASS = [20, 52, 68];
const PILLAR = [16, 24, 32];
const STRIPE = [214, 232, 228];
const CHASSIS = [20, 27, 33];
const METAL = [92, 112, 120];
const LAMP = [255, 240, 196];
const TAIL = [255, 60, 50];
const SIGN = [255, 184, 60];

/* ------------------------------- types --------------------------------- */
/*
 * sections: lengths from the front car to the rear one (bellows are in between)
 * doors:    door centre and width per section, measured from the section centre
 * bogies:   bogie centres per section
 * nose:     { len, taper, rake } — how the front narrows and leans back
 */
const GAP = 0.7;

export const TRAM_MODELS = {
  t40: {
    length: 29.14, width: 2.5, height: 3.57, twoWay: true,
    sections: [9.6, 8.54, 9.6],
    doors: [[[1.9, 1.35], [-2.7, 1.35]], [[0, 1.35]], [[2.7, 1.35], [-1.9, 1.35]]],
    bogies: [[-0.2], [2.6, -2.6], [0.2]],
    nose: { len: 1.5, taper: 0.3, rake: 0.85 },
    band: PILLAR, stripe: null, panto: 'arm',
  },
  evo2: {
    length: 21.9, width: 2.5, height: 3.5, twoWay: false,
    sections: [12.2, 9.0],
    doors: [[[3.9, 0.8], [0.4, 1.35], [-3.9, 1.35]], [[2.4, 1.35], [-2.2, 1.35]]],
    bogies: [[2.4, -5.0], [-2.0]],
    nose: { len: 1.35, taper: 0.26, rake: 0.6 },
    band: PILLAR, stripe: null, panto: 'arm',
  },
  kt8: {
    length: 30.3, width: 2.48, height: 3.45, twoWay: true,
    sections: [10.4, 8.1, 10.4],
    doors: [[[3.0, 1.3], [-2.9, 1.3]], [[0, 1.3]], [[2.9, 1.3], [-3.0, 1.3]]],
    bogies: [[1.1, -4.5], [], [4.5, -1.1]],
    nose: { len: 0.8, taper: 0.13, rake: 0.32 },
    band: METAL, stripe: STRIPE, panto: 'diamond',
  },
  vario22: {
    length: 22.8, width: 2.48, height: 3.4, twoWay: true,
    sections: [11.05, 11.05],
    doors: [[[3.9, 0.8], [0.5, 1.35], [-3.4, 1.35]], [[3.4, 1.35], [-0.5, 1.35], [-3.9, 0.8]]],
    bogies: [[2.3, -5.0], [-2.3]],
    nose: { len: 1.0, taper: 0.24, rake: 0.4 },
    band: METAL, stripe: STRIPE, panto: 'arm',
  },
  vario: {
    length: 15.1, width: 2.48, height: 3.25, twoWay: false,
    sections: [15.1],
    doors: [[[5.0, 1.3], [0, 1.3], [-4.9, 1.3]]],
    bogies: [[3.2, -3.2]],
    nose: { len: 1.2, taper: 0.3, rake: 0.55 },
    band: PILLAR, stripe: STRIPE, panto: 'arm',
  },
  t3plf: {
    length: 15.1, width: 2.5, height: 3.1, twoWay: false,
    sections: [15.1],
    doors: [[[5.0, 1.3], [0, 1.3], [-4.9, 1.3]]],
    bogies: [[3.2, -3.2]],
    nose: { len: 1.6, taper: 0.42, rake: 0.75 },
    band: METAL, stripe: STRIPE, panto: 'diamond',
  },
};
TRAM_MODELS.varioPlus = TRAM_MODELS.vario;

const COUPLING = 0.55; // gap between the two cars of a coupled set

/* ----------------------------- section mesh ---------------------------- */

function buildSection(spec, index) {
  const tint = new MeshBuilder();
  const fixed = new MeshBuilder();
  const len = spec.sections[index];
  const first = index === 0;
  const last = index === spec.sections.length - 1;
  const hw = spec.width / 2;
  const H = spec.height - 0.25; // the rest is roof equipment
  const x1 = len / 2;
  const x0 = -len / 2;
  const noseF = first ? spec.nose.len : 0;
  // the rear of a one-way car is flatter than its front
  const noseB = last ? spec.nose.len * (spec.twoWay ? 1 : 0.6) : 0;

  // cross-section from the skirt to the roof: [z, width factor]
  const L = [
    [0.28, 0.93], [0.82, 1], [1.0, 1], [1.28, 1], [2.42, 0.985], [H - 0.32, 0.94], [H - 0.06, 0.74], [H, 0.4],
  ];
  const put = (color) => (color === PAINT || color === PAINT_DARK ? tint : fixed);
  const inside = (x) => [x, 0, 1.6];

  const bandColor = (k, kind) => {
    if (kind === 'door' && k <= 3) return k === 0 ? PAINT : GLASS;
    if (k === 1 && spec.stripe) return spec.stripe;
    if (k === 3) return kind === 'glass' ? GLASS : spec.band;
    if (k === 4) return spec.band === PILLAR && kind !== 'door' ? PILLAR : PAINT;
    if (k >= 5) return PAINT_DARK;
    return PAINT;
  };

  /* --- side panels: split at doors and window pillars --- */
  const bodyF = x1 - noseF;
  const bodyB = x0 + noseB;
  const panels = (side) => {
    // one-way trams have doors on the right only
    const doors = spec.twoWay || side < 0 ? spec.doors[index] : [];
    const cuts = doors
      .map(([c, w]) => [Math.max(c - w / 2, bodyB + 0.05), Math.min(c + w / 2, bodyF - 0.05)])
      .sort((a, b) => a[0] - b[0]);
    const out = [];
    const windows = (a, b) => {
      if (b - a < 0.05) return;
      const n = Math.max(1, Math.round((b - a) / 1.55));
      const w = (b - a) / n;
      for (let i = 0; i < n; i++) {
        const s = a + i * w;
        const pillar = Math.min(0.07, w * 0.2);
        out.push([s, s + pillar, 'pillar'], [s + pillar, s + w - pillar, 'glass'], [s + w - pillar, s + w, 'pillar']);
      }
    };
    let x = bodyB;
    for (const [a, b] of cuts) {
      windows(x, a);
      const mid = (a + b) / 2;
      out.push([a, a + 0.07, 'frame'], [a + 0.07, mid - 0.03, 'door'], [mid - 0.03, mid + 0.03, 'frame'],
        [mid + 0.03, b - 0.07, 'door'], [b - 0.07, b, 'frame']);
      x = b;
    }
    windows(x, bodyF);
    return out;
  };

  for (const side of [1, -1]) {
    for (const [a, b, kind] of panels(side)) {
      for (let k = 0; k < L.length - 1; k++) {
        const color = kind === 'frame' && k <= 3 ? PAINT : bandColor(k, kind);
        const y0 = side * hw * L[k][1];
        const y1 = side * hw * L[k + 1][1];
        put(color).quad([a, y0, L[k][0]], [b, y0, L[k][0]], [b, y1, L[k + 1][0]], [a, y1, L[k + 1][0]], color, inside((a + b) / 2));
      }
    }
  }
  tint.quad([bodyB, hw * 0.4, H], [bodyF, hw * 0.4, H], [bodyF, -hw * 0.4, H], [bodyB, -hw * 0.4, H], PAINT_DARK, inside(0));

  /* --- noses and flat section ends --- */
  const nose = (dir, base, reach, isRear) => {
    const steps = 5;
    const at = (t, k, side) => {
      const [z, f] = L[k];
      // the windscreen leans back above the sill, the bumper pulls in slightly
      const lean = z > 1.1 ? ((z - 1.1) / (H - 1.1)) ** 1.35 * Math.min(spec.nose.rake, reach * 0.75) : (1.1 - z) * 0.12;
      const x = base + dir * (Math.sin((t * Math.PI) / 2) * (reach - lean));
      const narrow = 1 - spec.nose.taper * (1 - Math.cos((t * Math.PI) / 2));
      return [x, side * hw * f * narrow, z];
    };
    const o = inside(base - dir);
    const noseColor = (k) => {
      if (k === 3) return GLASS;
      if (k === 4) return isRear && !spec.twoWay ? PILLAR : GLASS;
      if (k === 1 && spec.stripe) return spec.stripe;
      return k >= 5 ? PAINT_DARK : PAINT;
    };
    for (let k = 0; k < L.length - 1; k++) {
      const color = noseColor(k);
      for (const side of [1, -1]) {
        for (let i = 0; i < steps; i++) {
          const a = i / steps;
          const b = (i + 1) / steps;
          put(color).quad(at(a, k, side), at(b, k, side), at(b, k + 1, side), at(a, k + 1, side), color, o);
        }
      }
      put(color).quad(at(1, k, 1), at(1, k, -1), at(1, k + 1, -1), at(1, k + 1, 1), color, o);
    }
    const top = L.length - 1;
    for (let i = 0; i < steps; i++) {
      tint.quad(at(i / steps, top, 1), at((i + 1) / steps, top, 1), at((i + 1) / steps, top, -1), at(i / steps, top, -1), PAINT_DARK, o);
    }
    // destination sign, head / tail lamps, coupler
    const signA = at(1, 4, 1);
    const signB = at(1, 5, 1);
    const mix = (t, y) => [signA[0] + (signB[0] - signA[0]) * t + dir * 0.03, y, signA[2] + (signB[2] - signA[2]) * t];
    fixed.quad(mix(0.3, 0.55), mix(0.3, -0.55), mix(0.85, -0.55), mix(0.85, 0.55), SIGN, o);
    const lampX = at(1, 1, 1);
    const lampColor = isRear ? TAIL : LAMP;
    for (const side of [1, -1]) {
      const y = side * Math.abs(lampX[1]) * 0.78;
      fixed.box(lampX[0] - 0.08, lampX[0] + 0.05, y - 0.13, y + 0.13, 0.72, 0.92, lampColor);
    }
    const bx = at(1, 0, 1)[0];
    fixed.box(Math.min(bx, bx + dir * 0.18), Math.max(bx, bx + dir * 0.18), -0.14, 0.14, 0.36, 0.52, CHASSIS);
  };
  const flatEnd = (x, dir) => {
    for (let k = 0; k < L.length - 1; k++) {
      const [z0, f0] = L[k];
      const [z1, f1] = L[k + 1];
      fixed.quad([x, hw * f0, z0], [x, -hw * f0, z0], [x, -hw * f1, z1], [x, hw * f1, z1], CHASSIS, inside(x - dir));
    }
  };
  if (first) nose(1, bodyF, noseF, false); else flatEnd(x1, 1);
  if (last) nose(-1, bodyB, noseB, true);
  else {
    flatEnd(x0, -1);
    // bellows towards the next section (slightly longer than the gap so it closes in curves)
    for (let i = 0; i < 4; i++) {
      const a = x0 - (GAP / 4) * i;
      const w = i % 2 ? 0.86 : 0.8;
      fixed.box(a - GAP / 4 - 0.04, a, -hw * w, hw * w, 0.4, H - 0.12 - (i % 2 ? 0 : 0.05), CHASSIS);
    }
  }

  /* --- chassis, bogies, wheels --- */
  fixed.box(bodyB, bodyF, -hw * 0.8, hw * 0.8, 0.2, 0.34, CHASSIS);
  for (const c of spec.bogies[index] ?? []) {
    fixed.box(c - 1.25, c + 1.25, -hw * 0.86, hw * 0.86, 0.12, 0.5, CHASSIS);
    for (const wx of [c - 0.9, c + 0.9]) {
      for (const side of [1, -1]) {
        const y = side * hw * 0.9;
        for (let i = 0; i < 10; i++) {
          const a = (i / 10) * Math.PI * 2;
          const b = ((i + 1) / 10) * Math.PI * 2;
          fixed.tri([wx, y, 0.33], [wx + 0.33 * Math.cos(a), y, 0.33 + 0.33 * Math.sin(a)],
            [wx + 0.33 * Math.cos(b), y, 0.33 + 0.33 * Math.sin(b)], METAL, [wx, 0, 0.33]);
        }
      }
    }
  }

  /* --- roof equipment --- */
  const pantoSection = spec.sections.length === 3 ? 1 : 0;
  const px = spec.sections.length === 1 ? 1.6 : 0;
  const clear = index === pantoSection ? px : null;
  for (const [c, l] of [[-len * 0.28, len * 0.2], [len * 0.24, len * 0.22]]) {
    if (clear != null && Math.abs(c - clear) < l / 2 + 0.7) continue;
    fixed.box(c - l / 2, c + l / 2, -hw * 0.56, hw * 0.56, H - 0.03, spec.height, METAL);
  }
  if (index === pantoSection) pantograph(fixed, px, H, spec.panto);

  return { tint: tint.build(), fixed: fixed.build() };
}

function pantograph(b, x, roof, kind) {
  const wire = 5.35;
  const knee = roof + (wire - roof) * 0.52;
  b.box(x - 0.75, x + 0.75, -0.6, 0.6, roof - 0.02, roof + 0.14, METAL);
  if (kind === 'diamond') {
    for (const y of [0.55, -0.55]) {
      for (const d of [1, -1]) {
        b.bar([x + d * 0.35, y, roof + 0.14], [x + d * 1.15, y, knee], 0.07, STRIPE);
        b.bar([x + d * 1.15, y, knee], [x, y * 0.8, wire], 0.06, STRIPE);
      }
    }
    for (const d of [1, -1]) b.bar([x + d * 1.15, -0.55, knee], [x + d * 1.15, 0.55, knee], 0.05, STRIPE);
  } else {
    b.bar([x - 0.6, 0, roof + 0.14], [x + 0.95, 0, knee], 0.12, STRIPE);
    b.bar([x + 0.95, 0.1, knee], [x - 0.35, 0.32, wire], 0.06, STRIPE);
    b.bar([x + 0.95, -0.1, knee], [x - 0.35, -0.32, wire], 0.06, STRIPE);
  }
  for (const d of [0.14, -0.14]) {
    const cx = (kind === 'diamond' ? x : x - 0.35) + d;
    b.bar([cx, -0.85, wire], [cx, 0.85, wire], 0.07, STRIPE);
  }
}

/* ------------------------------ instances ------------------------------ */

const cache = new Map();

/** Meshes are built on first use and shared by all vehicles of the type. */
export function tramMeshes(model) {
  if (!cache.has(model)) {
    const spec = TRAM_MODELS[model];
    cache.set(model, spec.sections.map((_, i) => buildSection(spec, i)));
  }
  return cache.get(model);
}

/** Section centres and half-lengths along the whole set, measured from its middle. */
export function sectionLayout(type) {
  const spec = TRAM_MODELS[type.model];
  const total = spec.length * type.cars + COUPLING * (type.cars - 1);
  const out = [];
  for (let car = 0; car < type.cars; car++) {
    let x = total / 2 - car * (spec.length + COUPLING);
    spec.sections.forEach((len, index) => {
      out.push({ index, center: x - len / 2, half: len / 2 });
      x -= len + GAP;
    });
  }
  return { total, sections: out };
}

/**
 * One instance per body section, grouped by mesh.
 *
 * @param {Array} vehicles   sampled vehicles (`shape` + `along` = position on the trip route)
 * @param {{scale:number, colorFor:Function, selectedId:string|null}} opts
 * @returns {{groups: Array<{key:string, mesh:object, items:Array}>, rest: Array}}
 *   rest = vehicles without their own model
 */
export function buildTramInstances(vehicles, { scale, colorFor, selectedId }) {
  const groups = new Map();
  const rest = [];
  for (const v of vehicles) {
    const type = v.mode === 'tram' ? tramType(v.vehicleNumber) : null;
    if (!type) {
      rest.push(v);
      continue;
    }
    const color =
      selectedId === v.id ? [245, 250, 248, 255]
        : (v.delaySec ?? 0) > 240 ? [255, 96, 64, v.stale ? 140 : 255]
          : [...colorFor(v), v.stale ? 130 : 255];
    const locate = locator(v, scale);
    const meshes = tramMeshes(type.model);
    for (const s of sectionLayout(type).sections) {
      const a = locate(s.center - s.half);
      const b = locate(s.center + s.half);
      const item = {
        position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0],
        yaw: headingYaw(a, b, v.lat),
        color,
      };
      const key = `${TRAM_MODELS[type.model] === TRAM_MODELS.vario ? 'vario' : type.model}-${s.index}`;
      if (!groups.has(key)) groups.set(key, { key, mesh: meshes[s.index], items: [] });
      groups.get(key).items.push(item);
    }
  }
  return { groups: [...groups.values()], rest };
}

/** Counter-clockwise angle from east, which is what deck.gl calls yaw. */
function headingYaw(a, b, lat) {
  return Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos(lat * DEG)) / DEG;
}

/** Returns a function: metres ahead of the vehicle's middle → lon/lat. */
function locator(v, scale) {
  const mLat = 111320;
  const mLon = 111320 * Math.cos(v.lat * DEG) || 1;
  const step = (from, bearing, d) => [
    from[0] + (d * Math.sin(bearing * DEG)) / mLon,
    from[1] + (d * Math.cos(bearing * DEG)) / mLat,
  ];
  // only at real scale does the track shape make sense; from afar the tram is enlarged
  if (scale > 1.5 || !v.shape || v.along == null) {
    return (d) => step([v.lon, v.lat], v.bearing ?? 0, d * scale);
  }
  const { path, cum } = v.shape;
  const total = cum[cum.length - 1];
  return (d) => {
    const want = v.along + d * scale;
    const s = clamp(want, 0, total);
    const at = pointAtDistance(path, cum, s);
    return want === s ? at.position : step(at.position, at.bearing, want - s);
  };
}
