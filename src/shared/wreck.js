// How a jet goes down. The server picks the ending when it happens and sends it along, so everybody
// sees the same one; the client draws it (render/wreck.js). Only for show: a wreck hurts nobody.
import { bearing } from './damage.js'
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
    const b = bearing(v, from, { ahead: 0, right: 0 })
    ahead = b.ahead
    if (Math.abs(b.right) > 0.12) side = b.right > 0 ? 1 : -1
  }
  if (luck < 0.1) return { end: 'blast', side }
  if (weapon === 'debris') return { end: 'half', side }
  if (weapon === 'missile') return { end: luck < 0.82 ? 'half' : 'wing', side }
  // Bullets from behind find the engines, from anywhere else mostly a wing.
  return { end: luck < (ahead < -0.7 ? 0.65 : 0.25) ? 'engine' : 'wing', side }
}
