/**
 * MeshBuilder — tiny helper for flat-shaded meshes with vertex colours.
 *
 * Units are metres, +z is up. Output is the attribute format deck.gl's
 * SimpleMeshLayer takes (`positions`, `normals`, `colors`, `texCoords`).
 */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class MeshBuilder {
  constructor() {
    this.p = [];
    this.n = [];
    this.c = [];
    /** local frame applied to every added vertex: rotate about z, then move */
    this.frame = { x: 0, y: 0, sin: 0, cos: 1 };
  }

  /** Runs `fn` in a local frame rotated by `deg` (counter-clockwise) and moved to x, y. */
  at(x, y, deg, fn) {
    const old = this.frame;
    const r = (deg * Math.PI) / 180;
    const s = Math.sin(r);
    const c = Math.cos(r);
    this.frame = {
      x: old.x + x * old.cos - y * old.sin,
      y: old.y + x * old.sin + y * old.cos,
      sin: old.sin * c + old.cos * s,
      cos: old.cos * c - old.sin * s,
    };
    fn(this);
    this.frame = old;
    return this;
  }

  /** `inside` = any point behind the face; the normal is turned away from it. */
  tri(a, b, c, color, inside) {
    let n = cross(sub(b, a), sub(c, a));
    const len = Math.hypot(...n);
    if (len < 1e-9) return this;
    n = n.map((v) => v / len);
    if (inside && dot(n, sub(a, inside)) < 0) {
      n = n.map((v) => -v);
      [b, c] = [c, b];
    }
    const f = this.frame;
    for (const v of [a, b, c]) {
      this.p.push(v[0] * f.cos - v[1] * f.sin + f.x, v[0] * f.sin + v[1] * f.cos + f.y, v[2]);
      this.n.push(n[0] * f.cos - n[1] * f.sin, n[0] * f.sin + n[1] * f.cos, n[2]);
      this.c.push(color[0] / 255, color[1] / 255, color[2] / 255);
    }
    return this;
  }

  quad(a, b, c, d, color, inside) {
    this.tri(a, b, c, color, inside);
    return this.tri(a, c, d, color, inside);
  }

  box(x0, x1, y0, y1, z0, z1, color, top = color) {
    const o = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const v = (x, y, z) => [x ? x1 : x0, y ? y1 : y0, z ? z1 : z0];
    this.quad(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1), color, o);
    this.quad(v(0, 1, 0), v(1, 1, 0), v(1, 1, 1), v(0, 1, 1), color, o);
    this.quad(v(0, 0, 0), v(0, 1, 0), v(0, 1, 1), v(0, 0, 1), color, o);
    this.quad(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1), color, o);
    return this.quad(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1), top, o);
  }

  /** Thin square bar between two points. */
  bar(a, b, w, color) {
    const d = sub(b, a);
    const ref = Math.abs(d[2]) > 0.9 * Math.hypot(...d) ? [1, 0, 0] : [0, 0, 1];
    const unit = (v) => v.map((x) => (x / Math.hypot(...v)) * (w / 2));
    const s = unit(cross(d, ref));
    const t = unit(cross(d, s));
    const ring = (q) =>
      [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => q.map((x, k) => x + s[k] * i + t[k] * j));
    const A = ring(a);
    const B = ring(b);
    const o = a.map((x, k) => (x + b[k]) / 2);
    for (let i = 0; i < 4; i++) this.quad(A[i], A[(i + 1) % 4], B[(i + 1) % 4], B[i], color, o);
    return this;
  }

  /** Vertical walls + flat roof over a CONVEX polygon. */
  prism(pts, z0, z1, color, top = color) {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const o = [cx, cy, (z0 + z1) / 2];
    pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      this.quad([...a, z0], [...b, z0], [...b, z1], [...a, z1], color, o);
      this.tri([...a, z1], [...b, z1], [cx, cy, z1], top, o);
    });
    return this;
  }

  /** Surface of revolution; profile = [[radius, z], …] from bottom to top. */
  lathe(x, y, profile, color, sides = 12, phase = 0) {
    const pt = (r, z, i) => {
      const a = ((i + phase) / sides) * Math.PI * 2;
      return [x + r * Math.cos(a), y + r * Math.sin(a), z];
    };
    for (let k = 0; k < profile.length - 1; k++) {
      const [r0, z0] = profile[k];
      const [r1, z1] = profile[k + 1];
      const paint = profile[k + 1][2] ?? color;
      const o = [x, y, (z0 + z1) / 2];
      for (let i = 0; i < sides; i++) {
        this.quad(pt(r0, z0, i), pt(r0, z0, i + 1), pt(r1, z1, i + 1), pt(r1, z1, i), paint, o);
      }
    }
    return this;
  }

  /** Pitched roof with the ridge along x; hip0 / hip1 shorten the ridge at its ends. */
  roof(x0, x1, y0, y1, z0, z1, color, { hip0 = 0, hip1 = 0, gable = color } = {}) {
    const ym = (y0 + y1) / 2;
    const o = [(x0 + x1) / 2, ym, z0];
    const r0 = [x0 + hip0, ym, z1];
    const r1 = [x1 - hip1, ym, z1];
    this.quad([x0, y0, z0], [x1, y0, z0], r1, r0, color, o);
    this.quad([x0, y1, z0], [x1, y1, z0], r1, r0, color, o);
    this.tri([x0, y0, z0], [x0, y1, z0], r0, hip0 ? color : gable, o);
    return this.tri([x1, y0, z0], [x1, y1, z0], r1, hip1 ? color : gable, o);
  }

  get empty() {
    return !this.p.length;
  }

  build() {
    const count = this.p.length / 3;
    return {
      attributes: {
        positions: { value: new Float32Array(this.p), size: 3 },
        normals: { value: new Float32Array(this.n), size: 3 },
        colors: { value: new Float32Array(this.c), size: 3 },
        texCoords: { value: new Float32Array(count * 2), size: 2 },
      },
    };
  }
}
