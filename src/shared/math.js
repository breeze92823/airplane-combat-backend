// Angles: yaw 0 looks down -Z and grows to the left, pitch grows upward, roll grows to the left
// (Three.js Euler order YXZ gives the same orientation).
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)
export const lerp = (a, b, t) => a + (b - a) * t
export const smooth = (t) => {
  t = clamp(t, 0, 1)
  return t * t * (3 - 2 * t)
}
export function wrapAngle(a) {
  if (a > Math.PI || a < -Math.PI) a -= Math.round(a / (Math.PI * 2)) * Math.PI * 2
  return a
}
export function forward(yaw, pitch, out) {
  const c = Math.cos(pitch)
  out.x = -Math.sin(yaw) * c
  out.y = Math.sin(pitch)
  out.z = -Math.cos(yaw) * c
  return out
}
export const yawOf = (x, z) => Math.atan2(-x, -z)
export const pitchOf = (x, y, z) => Math.atan2(y, Math.hypot(x, z))
// Small seeded generator, for scenery that must match everywhere.
export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
