// Aiming maths used by both sides: where the guns point and who the aim assist picks.
import { GUN } from './tuning.js'
import { clamp, forward, wrapAngle } from './math.js'

// The gun direction: the aim, but never further off the nose than the gimbal allows.
export function gunDirection(s, aimYaw, aimPitch, out) {
  const cosP = Math.max(0.17, Math.cos(s.pitch))
  let dy = wrapAngle(aimYaw - s.yaw) * cosP
  let dp = aimPitch - s.pitch
  const off = Math.hypot(dy, dp)
  if (off > GUN.gimbal) {
    dy *= GUN.gimbal / off
    dp *= GUN.gimbal / off
  }
  return forward(s.yaw + dy / cosP, s.pitch + dp, out)
}

// Angle (rad) between unit vector d and the direction from o to t.
export function angleTo(o, d, t) {
  const x = t.x - o.x
  const y = t.y - o.y
  const z = t.z - o.z
  const len = Math.hypot(x, y, z)
  if (len < 1e-6) return 0
  return Math.acos(clamp((x * d.x + y * d.y + z * d.z) / len, -1, 1))
}

// The target closest to the line of fire within `cone` and `range`, or null.
// targets: iterable of { x, y, z }.
export function pickAssist(o, d, targets, cone, range) {
  let best = null
  let bestAngle = cone
  for (const t of targets) {
    const dist = Math.hypot(t.x - o.x, t.y - o.y, t.z - o.z)
    if (dist > range || dist < 1) continue
    const a = angleTo(o, d, t)
    if (a <= bestAngle) {
      bestAngle = a
      best = t
    }
  }
  return best
}
