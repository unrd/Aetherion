// ============================================================================
// AETHERION — Math, Float64 Vectors, Matrices & Full 6DoF Quaternions
// ============================================================================

export const PI = Math.PI;
export const TAU = PI * 2;
export const DEG = PI / 180;

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a, b, t) => a + (b - a) * t;
export const ease = (t) => t * t * (3 - 2 * t);
export const smooth = (a, b, x) => ease(clamp((x - a) / (b - a)));
export const damp = (a, b, k, dt) => mix(a, b, 1 - Math.exp(-k * dt));
export const mod = (n, m) => ((n % m) + m) % m;

export const v3 = (x = 0, y = 0, z = 0) => [x, y, z];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const ma = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const lenSq = (a) => a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
export const len = (a) => Math.hypot(a[0], a[1], a[2]);
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const unit = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export const X_AXIS = [1, 0, 0];
export const Y_AXIS = [0, 1, 0];
export const Z_AXIS = [0, 0, 1];
export const ID_MAT3 = [X_AXIS, Y_AXIS, Z_AXIS];

// Basis convention: columns [right, up, forward] (right-handed: cross(up, forward) = right)
export function lookBasis(forward, up = Y_AXIS) {
  const f = unit(forward);
  let r = cross(up, f);
  if (len(r) < 1e-4) r = cross(Math.abs(f[0]) < 0.8 ? X_AXIS : Z_AXIS, f);
  r = unit(r);
  const u = unit(cross(f, r));
  return [r, u, f];
}

export function rotateMat3(m, p) {
  return [
    m[0][0] * p[0] + m[1][0] * p[1] + m[2][0] * p[2],
    m[0][1] * p[0] + m[1][1] * p[1] + m[2][1] * p[2],
    m[0][2] * p[0] + m[1][2] * p[1] + m[2][2] * p[2],
  ];
}

export function rollBasis(m, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [
    ma(mul(m[0], c), m[1], -s),
    ma(mul(m[1], c), m[0], s),
    m[2],
  ];
}

export function yawPitchRoll(yaw, pitch, bank = 0) {
  const cp = Math.cos(pitch);
  const f = [Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp];
  return rollBasis(lookBasis(f, Y_AXIS), bank);
}

// ---------------------------------------------------------------------------
// Unit Quaternion 6DoF Orientation ([x, y, z, w]) — Zero Gimbal Lock!
// ---------------------------------------------------------------------------
export function qNorm(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function qMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return qNorm([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

export function qFromAxisAngle(axis, rad) {
  const u = unit(axis);
  const h = rad * 0.5;
  const s = Math.sin(h);
  return [u[0] * s, u[1] * s, u[2] * s, Math.cos(h)];
}

export function qToBasis(q) {
  const [x, y, z, w] = q;
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)];
  const u = [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)];
  const f = [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  return [r, u, f];
}

export function basisToQ(m) {
  const [x, y, z] = m;
  const tr = x[0] + y[1] + z[2];
  let q;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q = [(y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s, s * 0.25];
  } else if (x[0] > y[1] && x[0] > z[2]) {
    const s = Math.sqrt(1 + x[0] - y[1] - z[2]) * 2;
    q = [s * 0.25, (y[0] + x[1]) / s, (z[0] + x[2]) / s, (y[2] - z[1]) / s];
  } else if (y[1] > z[2]) {
    const s = Math.sqrt(1 + y[1] - x[0] - z[2]) * 2;
    q = [(y[0] + x[1]) / s, s * 0.25, (z[1] + y[2]) / s, (z[0] - x[2]) / s];
  } else {
    const s = Math.sqrt(1 + z[2] - x[0] - y[1]) * 2;
    q = [(z[0] + x[2]) / s, (z[1] + y[2]) / s, s * 0.25, (x[1] - y[0]) / s];
  }
  return qNorm(q);
}

export function qSlerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  let s = 1;
  if (d < 0) { d = -d; s = -1; }
  if (d > 0.9995) {
    return qNorm([
      mix(a[0], b[0] * s, t),
      mix(a[1], b[1] * s, t),
      mix(a[2], b[2] * s, t),
      mix(a[3], b[3] * s, t),
    ]);
  }
  const om = Math.acos(clamp(d, -1, 1));
  const inv = 1 / Math.sin(om);
  const u = Math.sin((1 - t) * om) * inv;
  const v = Math.sin(t * om) * inv * s;
  return qNorm([
    a[0] * u + b[0] * v,
    a[1] * u + b[1] * v,
    a[2] * u + b[2] * v,
    a[3] * u + b[3] * v,
  ]);
}

// Rotate orientation quaternion in its own local space (yaw around local Y, pitch around local X, roll around local Z)
export function qRotateLocal(q, dYaw, dPitch, dRoll) {
  let out = q;
  if (Math.abs(dYaw) > 1e-7) out = qMul(out, qFromAxisAngle(Y_AXIS, dYaw));
  if (Math.abs(dPitch) > 1e-7) out = qMul(out, qFromAxisAngle(X_AXIS, -dPitch));
  if (Math.abs(dRoll) > 1e-7) out = qMul(out, qFromAxisAngle(Z_AXIS, dRoll));
  return qNorm(out);
}

export function flattenMat3(m) {
  return new Float32Array([
    m[0][0], m[0][1], m[0][2],
    m[1][0], m[1][1], m[1][2],
    m[2][0], m[2][1], m[2][2],
  ]);
}

export function hexRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function formatDist(meters) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} СВ.Л.`;
  return `${Math.round(meters)} М`;
}
