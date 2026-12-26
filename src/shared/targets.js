// Things to shoot at that are not jets: hot-air balloons, fuel tanks and drifting cargo. The server
// decides when one goes (SkySim.hitTarget); both sides know where they are from this file.
import { mulberry32 } from './math.js'

// health; radius for bullets, m; Cash and points for whoever finishes it. Little compared with a
// takedown, and gone for RESPAWN s: a treat on the way, not a way to earn.
export const TARGET_KINDS = {
  balloon: { health: 12, radius: 14, cash: 5, points: 5 },
  tank: { health: 24, radius: 7, cash: 10, points: 10 },
  cargo: { health: 18, radius: 7, cash: 15, points: 10 },
}
export const TARGET_RESPAWN = 90 // s

/** @returns {{ index: number, kind: string, x: number, y: number, z: number, drift: number }[]} */
export function buildTargets({ places, bases, islands, ships, heightAt }) {
  /** @type {{ index: number, kind: string, x: number, y: number, z: number, drift: number }[]} */
  const out = []
  const add = (kind, x, y, z, drift = 0) => out.push({ index: out.length, kind, x, y, z, drift })
  for (const p of places) {
    const spots = p.kind === 'harbour' ? [[-43, 7, -14], [43, 7, -14]] : p.kind === 'radar' ? [[22, 3.5, 4]] : []
    for (const [x, y, z] of spots) add('tank', p.x + x * Math.cos(p.yaw) + z * Math.sin(p.yaw), p.y0 + y, p.z + z * Math.cos(p.yaw) - x * Math.sin(p.yaw))
  }
  const rand = mulberry32(2024)
  const far = (x, z, list, d) => list.every((o) => Math.hypot(o.x - x, o.z - z) > d)
  for (let k = 0, tries = 0; k < 6 && tries < 500; tries++) {
    const a = rand() * 6.283
    const d = 500 + rand() * 1150
    const x = Math.cos(a) * d
    const z = Math.sin(a) * d
    if (!far(x, z, bases, 620) || !far(x, z, out.filter((o) => o.kind === 'balloon'), 500)) continue
    add('balloon', x, Math.max(0, heightAt(x, z)) + 110 + rand() * 120, z, 45)
    k++
  }
  for (let k = 0, tries = 0; k < 6 && tries < 3000; tries++) {
    const a = rand() * 6.283
    const d = 700 + rand() * 1250
    const x = Math.cos(a) * d
    const z = Math.sin(a) * d
    if (heightAt(x, z) > -25 || !far(x, z, bases, 560) || !far(x, z, out.filter((o) => o.kind === 'cargo'), 400)) continue
    if (ships.some((s) => Math.abs(Math.hypot(x - s.x, z - s.z) - s.r) < 110)) continue
    add('cargo', x, 2, z)
    k++
  }
  return out
}

// Where target t is after `time` s: balloons drift in slow circles.
export function targetAt(t, time, out) {
  const w = time * 0.03 + t.index * 2
  out.x = t.x + Math.cos(w) * t.drift
  out.y = t.y + (t.drift ? Math.sin(time * 0.11 + t.index) * 9 : 0)
  out.z = t.z + Math.sin(w) * t.drift
  return out
}

// The volcano erupts now and then, at the same moment for everybody. Only for show.
export const ERUPTION = { every: 170, lasts: 14 } // s
export const erupting = (time) => {
  const t = time % ERUPTION.every - (ERUPTION.every - ERUPTION.lasts)
  return t > 0 ? Math.sin((t / ERUPTION.lasts) * Math.PI) : 0
}
