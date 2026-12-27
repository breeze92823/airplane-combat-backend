// How a jet goes down. The server picks the ending when it happens and sends it along, so everybody
// sees the same one; the client draws it (render/wreck.js). Only for show: a wreck hurts nobody.
import { mulberry32 } from './math.js'

//   wing    a wing comes off: it spins down on fire
//   engine  the engines burst: a long smoking dive
//   half    breaks in two behind the cockpit
//   blast   the fuel goes up at once (rare)
//   crash   flew into something
export const ENDINGS = ['wing', 'engine', 'half', 'blast', 'crash']

// v: the victim's { x, y, z, yaw, pitch, roll }. from: where the last hit came from, or null.
// Returns the ending and the side it was hit on: 1 = its own right, -1 = left.
export function endingOf(weapon, v, from, seed) {
  const rand = mulberry32(seed)
  const luck = rand()
  let side = rand() < 0.5 ? -1 : 1
  if (weapon === 'crash') return { end: 'crash', side }
  let ahead = 0
  if (from) {
    const x = from.x - v.x, y = from.y - v.y, z = from.z - v.z
    const len = Math.hypot(x, y, z) || 1
    const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch), cr = Math.cos(v.roll), sr = Math.sin(v.roll)
    ahead = (x * -sy * cp + y * sp + z * -cy * cp) / len
    // The jet's own right, rolled and pitched with it.
    const right = (x * (cr * cy + sr * sp * sy) + y * sr * cp + z * (sr * sp * cy - cr * sy)) / len
    if (Math.abs(right) > 0.12) side = right > 0 ? 1 : -1
  }
  if (luck < 0.1) return { end: 'blast', side }
  if (weapon === 'missile') return { end: luck < 0.82 ? 'half' : 'wing', side }
  // Bullets from behind find the engines, from anywhere else mostly a wing.
  return { end: luck < (ahead < -0.7 ? 0.65 : 0.25) ? 'engine' : 'wing', side }
}
