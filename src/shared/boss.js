// The boss airship: every fifth round, everybody against it. Where it is follows from the time alone
// (like the ships), so only the health of its parts is sent. Bow to -z.
export const BOSS = {
  every: 5, // rounds
  radius: 1050, height: 470, speed: 26, // its circle, m and m/s
  hull: { x: 34, y: 34, z: 125 }, // half sizes of the ellipsoid jets crash into
  range: 520, // m its turrets reach
  shot: 10, // steps between two shots of a turret
  damage: 6,
  aim: 0.42, // chance to hit right in front of a turret, less further away
  // Health of all parts, times: 1 for a lone player with bots, and so much more for each further player.
  more: 0.7,
  points: 0.5, // per point of damage
  partPoints: 60, finalPoints: 200,
  ending: 7, // s of fireworks after it went down, then the results
}
// r: size for bullets. The core is out of reach until everything else is gone.
export const BOSS_PARTS = [
  { kind: 'turret', name: 'Turret', x: 0, y: 40, z: -52, r: 11, hp: 420 },
  { kind: 'turret', name: 'Turret', x: 0, y: 40, z: 48, r: 11, hp: 420 },
  { kind: 'turret', name: 'Turret', x: -40, y: -6, z: -14, r: 11, hp: 420 },
  { kind: 'turret', name: 'Turret', x: 40, y: -6, z: -14, r: 11, hp: 420 },
  { kind: 'engine', name: 'Engine', x: -46, y: -8, z: 66, r: 14, hp: 620 },
  { kind: 'engine', name: 'Engine', x: 46, y: -8, z: 66, r: 14, hp: 620 },
  { kind: 'core', name: 'Core', x: 0, y: -48, z: 4, r: 17, hp: 1500 },
]
export const CORE = BOSS_PARTS.length - 1
// often: 1 to 3, how much more often than usual (an event may say so).
export const isBossRound = (no, often = 1) => no % Math.max(2, Math.round(BOSS.every / often)) === 0
export const bossId = (i) => `boss/${i}`
export const bossPart = (id) => (typeof id === 'string' && id.startsWith('boss/') ? Number(id.slice(5)) : -1)
export const bossHealth = (i, players) => Math.round(BOSS_PARTS[i].hp * (1 + BOSS.more * (Math.max(1, players) - 1)))

// Where the airship is after `time` s: { x, y, z, yaw }.
export function bossAt(time, out) {
  const w = ((BOSS.speed / BOSS.radius) * time) % (Math.PI * 2)
  out.x = Math.cos(w) * BOSS.radius
  out.y = BOSS.height + Math.sin(time * 0.21) * 14
  out.z = Math.sin(w) * BOSS.radius
  out.yaw = Math.atan2(Math.sin(w), -Math.cos(w))
  return out
}
// Part i of an airship at `at`.
export function bossPartAt(i, at, out) {
  const p = BOSS_PARTS[i]
  const c = Math.cos(at.yaw), s = Math.sin(at.yaw)
  out.x = at.x + p.x * c + p.z * s
  out.y = at.y + p.y
  out.z = at.z + p.z * c - p.x * s
  return out
}
// Does a ball of radius r touch the hull?
export function hitsBoss(at, x, y, z, r) {
  const c = Math.cos(at.yaw), s = Math.sin(at.yaw)
  const dx = x - at.x, dz = z - at.z, h = BOSS.hull
  return Math.hypot((dx * c - dz * s) / (h.x + r), (y - at.y) / (h.y + r), (dx * s + dz * c) / (h.z + r)) < 1
}
