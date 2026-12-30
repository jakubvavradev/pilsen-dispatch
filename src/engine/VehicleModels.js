/**
 * VehicleModels — procedural 3D vehicle models
 * ============================================
 *
 * Instead of a generic arrow, each mode of transport is built from several extruded parts:
 * underframe, body shell, window band, roof and accessories (pantograph on the tram,
 * poles on the trolleybus, air conditioning on the bus). From above and from a tilt,
 * the vehicle thus looks like a tram / trolleybus / bus, not a triangle.
 *
 * The model is described in METRES in the vehicle's local frame:
 *     +x = forward,  +y = left,  z = height above the track / road
 *
 * The parts are then converted to lon/lat by rotating according to the heading. deck.gl SolidPolygonLayer
 * takes the vertex `z` as the extrusion base and `getElevation` as the part height,
 * so the boxes can be stacked on top of each other.
 *
 * Dimensions are based on real vehicles of the Pilsen transit operator
 * (Škoda ForCity 40T, Škoda 27Tr, SOR NB 12).
 */

import { clamp } from '../core/utils.js';

const DEG = Math.PI / 180;

/* ------------------------------ palette -------------------------------- */

const shade = (c, f) => [
  Math.round(c[0] * f),
  Math.round(c[1] * f),
  Math.round(c[2] * f),
];

/** Part tones derived from the line colour. */
export function toneColor(tone, base, alpha = 255) {
  switch (tone) {
    case 'dark':
      return [...shade(base, 0.28), alpha];
    case 'roof':
      return [...shade(base, 0.5), alpha];
    case 'glass':
      return [22, 54, 70, alpha];
    case 'trim':
      return [228, 246, 240, alpha];
    case 'lamp':
      return [255, 238, 190, alpha];
    case 'body':
    default:
      return [...base, alpha];
  }
}

/* ------------------------------ shapes --------------------------------- */

/**
 * Body shell footprint: a rectangle with chamfered corners (front / rear).
 * @param {number} xBack  rear edge (m)
 * @param {number} xFront front edge (m)
 * @param {number} hw     half width (m)
 * @param {number} taperF front taper 0–1
 * @param {number} taperB rear taper 0–1
 */
function shell(xBack, xFront, hw, taperF = 0, taperB = 0) {
  const len = xFront - xBack;
  const fw = hw * (1 - taperF);
  const bw = hw * (1 - taperB);
  const inF = xFront - len * 0.09;
  const inB = xBack + len * 0.09;
  return [
    [xFront, fw],
    [inF, hw],
    [inB, hw],
    [xBack, bw],
    [xBack, -bw],
    [inB, -hw],
    [inF, -hw],
    [xFront, -fw],
    [xFront, fw],
  ];
}

/** Plain rectangle (roof boxes, pantograph…). */
function slab(xBack, xFront, hw, yOffset = 0) {
  return [
    [xFront, yOffset + hw],
    [xBack, yOffset + hw],
    [xBack, yOffset - hw],
    [xFront, yOffset - hw],
    [xFront, yOffset + hw],
  ];
}

/* ---------------------------- blueprints ------------------------------ */
/*
 * part: { pts, z0, h, tone, lod }
 *   lod 0 = always drawn, 1 = from medium level of detail, 2 = close-up only
 * poles: [[x,y,z], …] — poles and pantographs as 3D lines
 */

function tramBlueprint() {
  const HW = 1.23; // 2.46 m wide vehicle
  const F = 15.5; // length 31 m
  return {
    id: 'tram',
    length: F * 2,
    height: 3.6,
    parts: [
      // frame / bogie
      { pts: shell(-F, F, HW * 0.9), z0: 0, h: 0.62, tone: 'dark', lod: 0 },
      // body shell: front section, bellows joint, rear section
      { pts: shell(3.4, F, HW, 0.34, 0), z0: 0.58, h: 2.5, tone: 'body', lod: 0 },
      { pts: shell(-3.4, 3.4, HW * 0.78), z0: 0.58, h: 2.42, tone: 'dark', lod: 0 },
      { pts: shell(-F, -3.4, HW, 0, 0.34), z0: 0.58, h: 2.5, tone: 'body', lod: 0 },
      // window band — slightly wider so it shows as a stripe from the side
      { pts: shell(4.1, F - 0.7, HW * 1.05, 0.3, 0), z0: 1.62, h: 0.95, tone: 'glass', lod: 1 },
      { pts: shell(-F + 0.7, -4.1, HW * 1.05, 0, 0.3), z0: 1.62, h: 0.95, tone: 'glass', lod: 1 },
      // roof
      { pts: shell(-F + 0.5, F - 0.5, HW * 0.85), z0: 3.06, h: 0.26, tone: 'roof', lod: 1 },
      // roof air conditioning
      { pts: slab(6.0, 11.5, HW * 0.5), z0: 3.3, h: 0.3, tone: 'dark', lod: 2 },
      { pts: slab(-11.5, -6.0, HW * 0.5), z0: 3.3, h: 0.3, tone: 'dark', lod: 2 },
      // headlights
      { pts: slab(F - 0.5, F - 0.1, 0.32, 0.72), z0: 0.85, h: 0.32, tone: 'lamp', lod: 2 },
      { pts: slab(F - 0.5, F - 0.1, 0.32, -0.72), z0: 0.85, h: 0.32, tone: 'lamp', lod: 2 },
    ],
    // pantograph: arm going up and back + horizontal collector strip
    poles: [
      [
        [1.6, 0, 3.32],
        [-2.4, 0, 4.85],
      ],
      [
        [-3.4, 0.55, 4.85],
        [-1.4, -0.55, 4.85],
      ],
    ],
    poleTone: 'trim',
  };
}

function trolleybusBlueprint() {
  const HW = 1.28; // 2.55 m
  const F = 6.1; // 12.2 m
  return {
    id: 'trolleybus',
    length: F * 2,
    height: 3.4,
    parts: [
      { pts: shell(-F, F, HW * 0.92), z0: 0, h: 0.52, tone: 'dark', lod: 0 },
      { pts: shell(-F, F, HW, 0.16, 0.1), z0: 0.48, h: 2.45, tone: 'body', lod: 0 },
      { pts: shell(-F + 0.5, F - 0.4, HW * 1.05, 0.22, 0.14), z0: 1.5, h: 0.92, tone: 'glass', lod: 1 },
      { pts: shell(-F + 0.4, F - 0.4, HW * 0.86), z0: 2.9, h: 0.24, tone: 'roof', lod: 1 },
      // traction equipment housing on the roof
      { pts: slab(0.4, 4.4, HW * 0.55), z0: 3.1, h: 0.34, tone: 'dark', lod: 1 },
      { pts: slab(F - 0.45, F - 0.08, 0.3, 0.78), z0: 0.8, h: 0.3, tone: 'lamp', lod: 2 },
      { pts: slab(F - 0.45, F - 0.08, 0.3, -0.78), z0: 0.8, h: 0.3, tone: 'lamp', lod: 2 },
    ],
    // two collector poles going back and up — the trolleybus's telltale feature
    poles: [
      [
        [-2.6, 0.5, 3.35],
        [-9.2, 0.34, 5.1],
      ],
      [
        [-2.6, -0.5, 3.35],
        [-9.2, -0.34, 5.1],
      ],
    ],
    poleTone: 'trim',
  };
}

function busBlueprint(len = 6.1, hw = 1.28) {
  return {
    id: 'bus',
    length: len * 2,
    height: 3.2,
    parts: [
      { pts: shell(-len, len, hw * 0.92), z0: 0, h: 0.5, tone: 'dark', lod: 0 },
      { pts: shell(-len, len, hw, 0.14, 0.08), z0: 0.46, h: 2.4, tone: 'body', lod: 0 },
      { pts: shell(-len + 0.5, len - 0.35, hw * 1.05, 0.2, 0.12), z0: 1.46, h: 0.9, tone: 'glass', lod: 1 },
      { pts: shell(-len + 0.4, len - 0.4, hw * 0.86), z0: 2.84, h: 0.22, tone: 'roof', lod: 1 },
      // air conditioning
      { pts: slab(-len + 1.2, -len + 4.0, hw * 0.5), z0: 3.04, h: 0.26, tone: 'dark', lod: 2 },
      { pts: slab(len - 0.42, len - 0.06, 0.28, 0.76), z0: 0.78, h: 0.3, tone: 'lamp', lod: 2 },
      { pts: slab(len - 0.42, len - 0.06, 0.28, -0.76), z0: 0.78, h: 0.3, tone: 'lamp', lod: 2 },
    ],
    poles: [],
  };
}

function railBlueprint() {
  const HW = 1.45; // 2.9 m
  const CAR = 11.6; // half car length (23.2 m)
  const PITCH = 24.4;
  const parts = [];
  for (let i = -1; i <= 1; i++) {
    const cx = i * PITCH;
    const first = i === 1;
    const last = i === -1;
    parts.push(
      { pts: shell(cx - CAR, cx + CAR, HW * 0.88), z0: 0.35, h: 0.85, tone: 'dark', lod: 0 },
      {
        pts: shell(cx - CAR, cx + CAR, HW, first ? 0.4 : 0.05, last ? 0.4 : 0.05),
        z0: 1.15, h: 2.5, tone: 'body', lod: 0,
      },
      {
        pts: shell(cx - CAR + 0.8, cx + CAR - 0.8, HW * 1.04, first ? 0.34 : 0.05, last ? 0.34 : 0.05),
        z0: 2.2, h: 0.95, tone: 'glass', lod: 1,
      },
      { pts: shell(cx - CAR + 0.6, cx + CAR - 0.6, HW * 0.84), z0: 3.62, h: 0.28, tone: 'roof', lod: 1 },
    );
  }
  parts.push(
    { pts: slab(PITCH - 0.6, PITCH - 0.15, 0.34, 0.86), z0: 1.5, h: 0.34, tone: 'lamp', lod: 2 },
    { pts: slab(PITCH - 0.6, PITCH - 0.15, 0.34, -0.86), z0: 1.5, h: 0.34, tone: 'lamp', lod: 2 },
  );
  return {
    id: 'rail',
    length: PITCH * 2 + CAR * 2,
    height: 4.6,
    parts,
    poles: [
      [
        [1.5, 0, 3.9],
        [-3.0, 0, 5.4],
      ],
      [
        [-4.2, 0.6, 5.4],
        [-1.8, -0.6, 5.4],
      ],
    ],
    poleTone: 'trim',
  };
}

export const BLUEPRINTS = {
  tram: tramBlueprint(),
  trolleybus: trolleybusBlueprint(),
  bus: busBlueprint(),
  regional: busBlueprint(6.3, 1.3),
  rail: railBlueprint(),
};

/* --------------------------- conversion to map ---------------------------- */

/**
 * At zoom 14 a real vehicle is only a few pixels on screen, so the model
 * is exaggerated from a distance. From zoom ~15.4 up the scale is 1:1 — up close
 * the tram is a real 31 m and the trolleybus 12 m.
 */
export function modelScale(zoom) {
  return clamp(Math.pow(2, 15.4 - zoom), 1, 9);
}

/**
 * Converts the parts of all vehicles to lon/lat.
 *
 * @param {Array} vehicles   vehicles with coordinates and heading
 * @param {object} opts      { zoom, colorFor, selectedId, exaggeration }
 * @returns {{ parts: Array, poles: Array, sizeFor: Function }}
 */
export function buildVehicleGeometry(vehicles, opts) {
  const { zoom, colorFor, selectedId } = opts;

  const scale = modelScale(zoom);
  // level of detail: everything up close, only the body from a distance
  const lod = zoom >= 14.6 ? 2 : zoom >= 12.8 ? 1 : 0;

  const parts = [];
  const poles = [];

  for (const v of vehicles) {
    const bp = BLUEPRINTS[v.mode] ?? BLUEPRINTS.bus;
    const base = colorFor(v);
    const selected = selectedId === v.id;
    const late = (v.delaySec ?? 0) > 240;

    const b = (v.bearing ?? 0) * DEG;
    const sinB = Math.sin(b);
    const cosB = Math.cos(b);
    const mLat = 111320;
    const mLon = 111320 * Math.cos(v.lat * DEG) || 1;

    // local metres → lon/lat (planar approximation, accurate enough at city scale)
    const toLngLat = (x, y, z) => {
      const X = x * scale;
      const Y = y * scale;
      return [
        v.lon + (X * sinB - Y * cosB) / mLon,
        v.lat + (X * cosB + Y * sinB) / mLat,
        z * scale,
      ];
    };

    for (const part of bp.parts) {
      if (part.lod > lod) continue;
      const polygon = part.pts.map(([x, y]) => toLngLat(x, y, part.z0));
      let color;
      if (selected) {
        color = part.tone === 'glass' ? [120, 200, 220, 255] : [245, 250, 248, 255];
      } else if (late && part.tone === 'body') {
        color = [255, 96, 64, v.stale ? 140 : 240];
      } else {
        color = toneColor(part.tone, base, v.stale ? 130 : 245);
      }
      parts.push({
        polygon,
        height: part.h * scale,
        color,
        vehicleId: v.id,
      });
    }

    if (lod >= 1 && bp.poles?.length) {
      const poleColor = selected ? [255, 255, 255, 255] : toneColor(bp.poleTone ?? 'trim', base, 210);
      for (const line of bp.poles) {
        poles.push({
          path: line.map(([x, y, z]) => toLngLat(x, y, z)),
          color: poleColor,
        });
      }
    }
  }

  return { parts, poles, scale, lod };
}

/** Model height in metres on the map (for placing the label above the vehicle). */
export function modelHeight(mode, scale) {
  return (BLUEPRINTS[mode] ?? BLUEPRINTS.bus).height * scale;
}

/** Model length in metres on the map (for the glow radius and selection ring). */
export function modelLength(mode, scale) {
  return (BLUEPRINTS[mode] ?? BLUEPRINTS.bus).length * scale;
}
