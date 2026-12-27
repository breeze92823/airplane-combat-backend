// Four maps, of which ROTATION says which are played, one after the other by round. Bases and ships are at the same places in all of them, so
// flying, landing and sailing never depend on the map. Each is worked out when it is first needed.
// How they look is in the client's moods.js.
import { CORAL_ISLES, createMap } from './map.js'
import { mulberry32 } from './math.js'

const baseTurn = CORAL_ISLES.baseTurn
const clouds = 15 // the cloud shader is built for this many
// The outer islands stay where ships and runways expect them: only what stands on them changes.
// k: a little smaller, where another coastline would reach into a runway or a shipping lane.
const around = (kinds, k = 1) => CORAL_ISLES.islands.slice(1).map((v, i) => ({ ...v, r: v.r * k, ...kinds[i % kinds.length] }))

const canyon = () => createMap({
  id: 'canyon-run', name: 'Canyon Run', seed: 23, clouds, baseTurn,
  // One huge table mountain, cut into four by two canyons that cross in the middle.
  islands: [{ x: 0, z: 0, r: 680, h: 300, kind: 'mesa' }, ...around([{ kind: 'mesa', h: 170 }, { kind: 'mesa', h: 120 }, { kind: 'hill', h: 110 }], 0.9)],
  trenches: [
    { ax: 0, az: -950, bx: 0, bz: 950, width: 125, floor: 4 },
    { ax: -900, az: 330, bx: 900, bz: -330, width: 115, floor: 4 },
  ],
  arches: [
    { x: 1010, z: -170, yaw: 0.35, span: 230, height: 190, r: 21 },
    { x: 0, z: 520, yaw: 0, span: 190, height: 150, r: 15 },
    { x: 0, z: -520, yaw: 0, span: 190, height: 150, r: 15 },
    { x: -960, z: 110, yaw: 0, span: 150, height: 120, r: 16 },
  ],
  stacks: [{ x: 560, z: 1130, r: 30, h: 240 }, { x: 690, z: 1150, r: 24, h: 190 }, { x: -430, z: -1080, r: 26, h: 210 }, { x: -340, z: -1130, r: 18, h: 130 }],
  routes: [
    { id: 'long-canyon', name: 'Long Canyon', gates: [{ x: 0, y: 55, z: -520, yaw: 0, r: 62 }, { x: 0, y: 55, z: 0, yaw: 0, r: 70 }, { x: 0, y: 55, z: 520, yaw: 0, r: 62 }] },
    { id: 'cross-cut', name: 'Cross Cut', gates: [{ x: -330, y: 50, z: 121, yaw: 1.2197, r: 58 }, { x: 330, y: 50, z: -121, yaw: 1.2197, r: 58 }] },
    { id: 'red-gate', name: 'Red Gate', gates: [{ x: 1010, y: 75, z: -170, yaw: 0.35, r: 92 }] },
    { id: 'lone-arch', name: 'Lone Arch', gates: [{ x: -960, y: 48, z: 110, yaw: 0, r: 56 }] },
  ],
  places: [
    { kind: 'radar', x: -1180, z: -700 }, { kind: 'radar', x: 1230, z: 640, yaw: 1 }, { kind: 'harbour', island: 4, angle: 3.6 },
    { kind: 'turbine', x: 1000, z: -1000, yaw: 0.4 }, { kind: 'turbine', x: 1080, z: -920, yaw: 0.4 },
  ],
})

const frost = () => createMap({
  id: 'frost-peaks', name: 'Frost Peaks', seed: 37, clouds, baseTurn,
  islands: [{ x: 0, z: 0, r: 640, h: 560, kind: 'peak' }, ...around([{ kind: 'peak', h: 210 }, { kind: 'hill', h: 190 }])],
  trenches: [{ ax: -330, az: -900, bx: -330, bz: 900, width: 120, floor: 4 }],
  arches: [
    { x: 1010, z: -170, yaw: 0.35, span: 200, height: 150, r: 15 },
    { x: -960, z: -60, yaw: 0.1, span: 130, height: 105, r: 11 },
    { x: -960, z: 240, yaw: -0.1, span: 130, height: 105, r: 11 },
  ],
  // Icebergs.
  stacks: [{ x: 560, z: 1130, r: 34, h: 95 }, { x: 680, z: 1160, r: 28, h: 130 }, { x: 790, z: 1080, r: 20, h: 60 }, { x: -430, z: -1080, r: 36, h: 110 }],
  routes: [
    { id: 'ice-gate', name: 'Ice Gate', gates: [{ x: 1010, y: 60, z: -170, yaw: 0.35, r: 80 }] },
    { id: 'twin-arches', name: 'Twin Arches', gates: [{ x: -960, y: 42, z: -60, yaw: 0.1, r: 54 }, { x: -960, y: 42, z: 240, yaw: -0.1, r: 54 }] },
    { id: 'glacier', name: 'The Glacier', gates: [{ x: -330, y: 52, z: -180, yaw: 0, r: 62 }, { x: -330, y: 52, z: 180, yaw: 0, r: 62 }] },
    { id: 'icebergs', name: 'The Icebergs', gates: [{ x: 620, y: 45, z: 1145, yaw: 0.25, r: 38 }] },
  ],
  places: [
    { kind: 'lighthouse', island: 7, angle: 2.4, inland: 12 }, { kind: 'lighthouse', island: 5, angle: 1.9, inland: 12 },
    { kind: 'radar', x: -80, z: -1480, yaw: 2 }, { kind: 'radar', x: 1230, z: 640 }, { kind: 'harbour', island: 4, angle: 3.6 },
  ],
})

// Streets every 105 m, two wide avenues through the middle, taller towers towards it.
const LANES = [-410, -305, -200, -95, 95, 200, 305, 410]
export const NEEDLE = { x: -95, z: -95, h: 430 } // the landmark
function towers() {
  const rand = mulberry32(404)
  const out = []
  for (const x of LANES) for (const z of LANES) {
    const d = Math.hypot(x, z)
    if (d > 460) continue
    const needle = x === NEEDLE.x && z === NEEDLE.z
    const w = needle ? 60 : 40 + rand() * 20, deep = needle ? 60 : 40 + rand() * 20
    const h = needle ? NEEDLE.h : (70 + rand() * 90) * (1.75 - d / 460)
    out.push({ kind: 'tower', x, z, tone: Math.floor(rand() * 4), parts: [{ x: 0, y: h / 2 - 4, z: 0, w, h: h + 8, d: deep }] })
  }
  return out
}
const city = () => createMap({
  id: 'neon-city', name: 'Neon City', seed: 51, clouds, baseTurn,
  islands: [{ x: 0, z: 0, r: 640, h: 0, kind: 'flat' }, ...around([{ kind: 'hill', h: 90 }, { kind: 'mesa', h: 70 }], 0.9)],
  trenches: [],
  arches: [{ x: 1010, z: -170, yaw: 0.35, span: 220, height: 170, r: 13 }, { x: -960, z: 110, yaw: 0, span: 150, height: 115, r: 11 }],
  stacks: [{ x: 560, z: 1130, r: 16, h: 150 }, { x: 665, z: 1150, r: 16, h: 150 }],
  routes: [
    { id: 'main-street', name: 'Main Street', gates: [{ x: 0, y: 50, z: -300, yaw: 0, r: 52 }, { x: 0, y: 50, z: 300, yaw: 0, r: 52 }] },
    { id: 'cross-town', name: 'Cross Town', gates: [{ x: -300, y: 50, z: 0, yaw: Math.PI / 2, r: 52 }, { x: 300, y: 50, z: 0, yaw: Math.PI / 2, r: 52 }] },
    { id: 'neon-ring', name: 'Neon Ring', gates: [{ x: 1010, y: 70, z: -170, yaw: 0.35, r: 90 }] },
    { id: 'harbour-gate', name: 'Harbour Gate', gates: [{ x: -960, y: 46, z: 110, yaw: 0, r: 56 }] },
  ],
  places: [
    ...towers(),
    { kind: 'harbour', island: 4, angle: 3.6 }, { kind: 'harbour', island: 3, angle: 0.35 }, { kind: 'radar', x: -1180, z: -700 },
    { kind: 'lighthouse', island: 7, angle: 2.4, inland: 12 }, { kind: 'lighthouse', island: 2, angle: -0.5, inland: 12 },
  ],
})

const makers = [() => CORAL_ISLES, canyon, frost, city]
const ready = []
export const MAP_COUNT = makers.length
export const getMap = (i) => (ready[i] ||= makers[i]())
// For now only Coral Isles. All four: [0, 1, 2, 3] (Coral Isles, Canyon Run, Frost Peaks, Neon City).
export const ROTATION = [0]
export const mapOfRound = (no) => ROTATION[(no - 1) % ROTATION.length]
