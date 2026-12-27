// Everything of the scenery that can be destroyed. Both sides build the same list from the map; the
// server keeps the health and sends the stage of whatever is not whole (state.broken):
//   0 whole, 1 hurt, 2 burning, 3 broken
// Bases, the land, quays and the cores of towers are not in here: they always stay.
import { mulberry32 } from './math.js'
import { SHIP_KINDS } from './ships.js'

// mat: sound and debris. cash, points: for whoever breaks it (less and less, see SMASH). back: s until it
// is whole again. blast: what it does to things around it, `wait` s later. fall: topples, and takes down
// jets it lands on. core: stays solid.
const SOON = 90, LATE = 300
export const BREAKS = {
  house: { health: 12, mat: 'wood', cash: 2, points: 3, back: SOON },
  chapel: { health: 30, mat: 'stone', cash: 4, points: 5, back: SOON },
  column: { health: 18, mat: 'stone', cash: 2, points: 3, back: SOON },
  sail: { health: 12, mat: 'wood', cash: 3, points: 5, back: SOON },
  containers: { health: 30, mat: 'metal', cash: 4, points: 5, back: SOON, blast: { r: 30, damage: 90, wait: 0.55 } },
  turbine: { health: 60, mat: 'metal', cash: 8, points: 10, back: SOON, fall: 48 },
  radar: { health: 60, mat: 'metal', cash: 8, points: 10, back: SOON, blast: { r: 20, damage: 40, wait: 0.4 } },
  patrol: { health: 60, mat: 'metal', cash: 8, points: 10, back: SOON, blast: { r: 22, damage: 60, wait: 0.5 } },
  crane: { health: 72, mat: 'metal', cash: 8, points: 10, back: LATE, fall: 34, blast: { r: 26, damage: 80, wait: 1.7 } },
  warehouse: { health: 90, mat: 'metal', cash: 10, points: 15, back: LATE, blast: { r: 30, damage: 90, wait: 0.7 } },
  tower: { health: 180, mat: 'glass', cash: 10, points: 15, back: LATE, core: true, big: true },
  lighthouse: { health: 150, mat: 'stone', cash: 20, points: 25, back: LATE, fall: 40, big: true },
  arch: { health: 480, mat: 'stone', cash: 25, points: 30, back: LATE, big: true },
  cargo: { health: 300, mat: 'metal', cash: 30, points: 30, back: LATE, big: true },
  carrier: { health: 720, mat: 'metal', cash: 50, points: 50, back: LATE, big: true },
}
export const BROKEN = 3
export const stageOf = (share) => (share <= 0 ? 3 : share < 0.35 ? 2 : share < 0.7 ? 1 : 0)
export const SMASH = {
  window: 5, // s to the next one for a combo
  most: 5, // points times this at most
  fade: 0.85, // each one paid within CASH.repeatWindow is worth this much less...
  least: 0.1, // ...down to this
  missile: 90, // damage a missile does to scenery...
  reach: 12, // ...this far around it, m
  crash: 60, // and a jet that flies into it
  prize: 100, // Cash for the most destruction between two visits of the airship
}
// A falling thing: how far over it is after t s, rad.
export const FALL_TIME = 1.6
export const fallAngle = (t) => (Math.PI / 2) * Math.min(1, Math.max(0, t) / FALL_TIME) ** 2.2

// Which solid boxes of a place belong together, by their number in PLACE_PARTS.
// at: where it stands (and tips over), in the place's axes.
const GROUPS = {
  lighthouse: [{ kind: 'lighthouse', parts: [0], at: [0, 0, 0] }],
  radar: [{ kind: 'radar', parts: [0, 1], at: [0, 0, 6] }],
  turbine: [{ kind: 'turbine', parts: [0], at: [0, 0, 0] }],
  tower: [{ kind: 'tower', parts: [0], at: [0, 0, 0] }],
  harbour: [
    { kind: 'crane', parts: [1, 2], at: [-26, 3, -30] }, { kind: 'crane', parts: [3, 4], at: [26, 3, -30], tone: 1 },
    { kind: 'warehouse', parts: [5], at: [-30, 3, 0] }, { kind: 'warehouse', parts: [6], at: [24, 3, 0], tone: 1 },
    ...[-8, -2.6, 2.8].map((x, tone) => ({ kind: 'containers', boxes: [{ x: 0, y: 5, z: 0, w: 5, h: 10, d: 12 }], at: [x, 3, -18], tone })),
  ],
}

// Where houses and chapels stand. Not solid: only bullets and blasts find them.
function villages(map) {
  const rand = mulberry32(404)
  const out = []
  let made = 0
  for (let tries = 0; made < 7 && tries < 900; tries++) {
    const isl = map.islands[Math.floor(rand() * map.islands.length)]
    const a = rand() * 6.28, d = isl.r * (0.55 + rand() * 0.5)
    const x = isl.x + Math.cos(a) * d, z = isl.z + Math.sin(a) * d, y = map.heightAt(x, z)
    if (y < 6 || y > 32 || map.places.some((p) => Math.hypot(p.x - x, p.z - z) < 120)) continue
    const spots = []
    for (let k = 0; k < 60 && spots.length < 11; k++) {
      const q = rand() * 6.28, r = 10 + rand() * 62, hx = x + Math.cos(q) * r, hz = z + Math.sin(q) * r, hy = map.heightAt(hx, hz)
      const steep = Math.abs(map.heightAt(hx + 6, hz) - hy) + Math.abs(map.heightAt(hx, hz + 6) - hy)
      if (hy < 5 || hy > 42 || steep > 1.8 || spots.some((s) => Math.hypot(s[0] - hx, s[2] - hz) < 14)) continue
      spots.push([hx, hy, hz])
    }
    if (spots.length < 6) continue
    made++
    for (const [hx, hy, hz] of spots) out.push({ kind: 'house', x: hx, y: hy, z: hz, yaw: Math.atan2(hx - x, hz - z) + Math.PI, boxes: [{ x: 0, y: 3.5, z: 0, w: 10, h: 9, d: 8 }] })
    out.push({ kind: 'chapel', x, y, z, yaw: rand() * 6, boxes: [{ x: 0, y: 4, z: 0, w: 7, h: 11, d: 11 }, { x: 0, y: 11, z: 7, w: 5, h: 26, d: 5 }] })
  }
  return out
}
function ruins(map) {
  const rand = mulberry32(77)
  const out = []
  for (const [x, z] of [[-890, 1090], [960, -900], [40, 1400]]) for (let i = 0; i < 9; i++) {
    const a = (i / 9) * 6.28, cx = x + Math.cos(a) * 19, cz = z + Math.sin(a) * 19, y = map.heightAt(cx, cz), h = 3 + rand() * 9
    if (y > 1) out.push({ kind: 'column', x: cx, y, z: cz, yaw: a, tall: h, boxes: [{ x: 0, y: h / 2, z: 0, w: 3.4, h: h + 1, d: 3.4 }] })
  }
  return out
}

// map: what createMap has so far. Marks solid parts with the number of their item: place.items[part],
// capsule.item, and map.shipItems[ship].
export function buildBreakables(map) {
  const out = []
  const add = (o) => {
    let r = 0, top = 0, low = 1e9
    for (const b of o.boxes ?? []) {
      top = Math.max(top, b.y + b.h / 2)
      low = Math.min(low, b.y - b.h / 2)
    }
    const mid = o.mid ?? (top + low) / 2
    for (const b of o.boxes ?? []) r = Math.max(r, Math.hypot(Math.abs(b.x) + b.w / 2, Math.abs(b.y - mid) + b.h / 2, Math.abs(b.z) + b.d / 2))
    out.push({ index: out.length, yaw: 0, tone: 0, place: -1, ship: -1, arch: -1, r, mid, top, ...o })
    return out.length - 1
  }
  map.places.forEach((p, place) => {
    p.items = p.parts.map(() => -1)
    for (const g of GROUPS[p.kind] ?? []) {
      const [ax, ay, az] = g.at, c = Math.cos(p.yaw), s = Math.sin(p.yaw)
      const boxes = g.boxes ?? g.parts.map((k) => { const b = p.parts[k]; return { ...b, x: b.x - ax, y: b.y - ay, z: b.z - az } })
      const i = add({ kind: g.kind, place, tone: g.tone ?? p.tone ?? 0, x: p.x + ax * c + az * s, y: p.y0 + ay, z: p.z + az * c - ax * s, yaw: p.yaw, boxes })
      for (const k of g.parts ?? []) p.items[k] = i
    }
  })
  for (const v of villages(map)) add(v)
  for (const v of ruins(map)) add(v)
  const shipItems = map.ships.map((s, ship) => add({ kind: s.kind, ship, x: 0, y: 0, z: 0, boxes: SHIP_KINDS[s.kind].parts }))
  map.arches.forEach((a, arch) => {
    const mine = map.capsules.filter((c) => c.arch === arch)
    const i = add({ kind: 'arch', arch, x: a.x, y: 0, z: a.z, yaw: a.yaw, mid: a.height / 2, r: Math.hypot(a.span / 2, a.height / 2) + a.r * 2 })
    for (const c of mine) c.item = i
  })
  return { items: out, shipItems }
}
