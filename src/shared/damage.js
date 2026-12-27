// Where a jet is hurt. The server adds up the damage per zone and sends how bad each one is, so
// everybody, also who joins later, sees the same holes and missing parts. Only for show: it changes
// nothing about how a jet flies or fights.
export const ZONE = { RIGHT: 0, LEFT: 1, TAIL: 2, NOSE: 3 }
// Share of the full health lost in one zone from which it looks scratched, badly hit, broken.
export const WOUND = [0.06, 0.18, 0.3]

// Where a point lies as seen from a jet { x, y, z, yaw, pitch, roll }: right and ahead, -1..1.
export function bearing(v, from, out) {
  const x = from.x - v.x, y = from.y - v.y, z = from.z - v.z
  const len = Math.hypot(x, y, z) || 1
  const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch), cr = Math.cos(v.roll), sr = Math.sin(v.roll)
  out.ahead = (x * -sy * cp + y * sp + z * -cy * cp) / len
  out.right = (x * (cr * cy + sr * sp * sy) + y * sr * cp + z * (sr * sp * cy - cr * sy)) / len
  return out
}
const at = { ahead: 0, right: 0 }
// The zone a hit lands in. luck 0..1: shots from straight behind also find the wings.
export function zoneOf(v, from, luck) {
  if (!from) return Math.floor(luck * 3.99)
  bearing(v, from, at)
  const side = at.right > 0.12 || (at.right > -0.12 && luck * 10 % 1 < 0.5) ? ZONE.RIGHT : ZONE.LEFT
  if (at.ahead < -0.7) return luck < 0.6 ? ZONE.TAIL : side
  if (at.ahead > 0.7) return luck < 0.6 ? ZONE.NOSE : side
  return side
}

// zones: damage per zone. lost: health missing now; repairs shrink all zones alike (zones is changed).
// Two bits per zone, then two for the zone hit last.
export function packWounds(zones, lost, max, last) {
  const sum = zones[0] + zones[1] + zones[2] + zones[3]
  if (sum > lost) for (let i = 0; i < 4; i++) zones[i] *= lost > 0 ? lost / sum : 0
  let code = last << 8
  for (let i = 0; i < 4; i++) code |= woundOf(zones[i] / max) << (i * 2)
  return code
}
const woundOf = (share) => (share >= WOUND[2] ? 3 : share >= WOUND[1] ? 2 : share >= WOUND[0] ? 1 : 0)
export const woundIn = (code, zone) => (code >> (zone * 2)) & 3
export const lastZone = (code) => (code >> 8) & 3
