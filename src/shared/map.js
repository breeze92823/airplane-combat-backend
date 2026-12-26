// Map builder: one definition gives the client its scenery and the server its collisions.
//   heightAt(x, z)       terrain height, m (sea level is 0)
//   hits(x, y, z, r)     is a ball touching land or a rock?
//   bases                the five home bases: place, heading, parking spot, solid boxes
//   steerClear(...)      a heading that goes around the bases' guns
//   clear(a, b)          straight line free of land? (rocks are ignored: they are thin)
//   inCloud(p) / cloudBetween(a, b)
import { clamp, lerp, mulberry32, smooth, wrapAngle, yawOf } from './math.js'
import { AA, BASE } from './tuning.js'

const SEABED = -40

function hash(ix, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 974711)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
function valueNoise(x, z, seed) {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const u = smooth(x - ix)
  const v = smooth(z - iz)
  return lerp(
    lerp(hash(ix, iz, seed), hash(ix + 1, iz, seed), u),
    lerp(hash(ix, iz + 1, seed), hash(ix + 1, iz + 1, seed), u),
    v,
  )
}

function segmentDistance(px, py, pz, c) {
  const vx = c.bx - c.ax
  const vy = c.by - c.ay
  const vz = c.bz - c.az
  const t = clamp(((px - c.ax) * vx + (py - c.ay) * vy + (pz - c.az) * vz) / (vx * vx + vy * vy + vz * vz || 1), 0, 1)
  return Math.hypot(px - c.ax - vx * t, py - c.ay - vy * t, pz - c.az - vz * t)
}

// The centre line of an arch as points, foot to foot. Its opening faces along `yaw`.
export function archPoints(a, segments = 10) {
  const out = []
  for (let i = 0; i <= segments; i++) {
    const t = (i / segments) * Math.PI
    const side = -Math.cos(t) * a.span * 0.5
    out.push({ x: a.x + Math.cos(a.yaw) * side, y: -12 + Math.sin(t) * (a.height + 12), z: a.z - Math.sin(a.yaw) * side })
  }
  return out
}

// The four gun turrets on a base's deck (x, z in the base's own axes) and the height of their barrels.
export const BASE_GUNS = [{ x: -46, z: -116 }, { x: 46, z: -116 }, { x: -46, z: 118 }, { x: 46, z: 118 }]
export const GUN_Y = BASE.deck + 7

// A base's solid parts in its own axes: the runway points to -z, +x is right, y is up from the sea.
// The client draws exactly these boxes.
export const BASE_PARTS = {
  deck: { x: 0, y: BASE.deck / 2 + 1, z: 0, w: 110, h: BASE.deck - 2, d: 260 },
  hangar: { x: -36, y: BASE.deck + 8, z: 72, w: 32, h: 16, d: 42 },
  tower: { x: 42, y: BASE.deck + 16, z: 92, w: 10, h: 32, d: 10 },
  ...Object.fromEntries(BASE_GUNS.map((g, i) => [`gun${i}`, { ...g, y: BASE.deck + 4, w: 8, h: 8, d: 8 }])),
}
export const BASE_PARK = { x: 0, z: 92 } // where the owner's jet waits
export const BASE_PADS = [{ x: 32, z: 46 }, { x: 32, z: 8 }] // parking spots of the two duplicates
const BASE_REACH = 160 // m, nothing solid further from the middle of a base

// A point in a base's own axes -> the world.
export function baseToWorld(b, x, z) {
  const c = Math.cos(b.yaw)
  const s = Math.sin(b.yaw)
  return { x: b.x + x * c + z * s, z: b.z - x * s + z * c }
}

// Evenly spaced on a ring, every runway pointing at the middle of the map.
function placeBases(turn) {
  return Array.from({ length: BASE.count }, (_, index) => {
    const a = turn + (index / BASE.count) * Math.PI * 2
    const x = Math.cos(a) * BASE.ring
    const z = Math.sin(a) * BASE.ring
    const b = { index, x, z, yaw: yawOf(-x, -z) }
    b.park = { ...baseToWorld(b, BASE_PARK.x, BASE_PARK.z), y: BASE.parkY, yaw: b.yaw }
    b.pads = BASE_PADS.map((p) => ({ ...baseToWorld(b, p.x, p.z), y: BASE.parkY, yaw: b.yaw }))
    return b
  })
}

// How far a point is from base b, the way its guns measure it.
export const baseDistance = (b, p) => Math.hypot(p.x - b.x, p.y - BASE.deck, p.z - b.z)

// Is a ball touching something solid of base b?
function hitsBase(b, x, y, z, r) {
  const dx = x - b.x
  const dz = z - b.z
  const reach = BASE_REACH + r
  if (Math.abs(dx) > reach || Math.abs(dz) > reach) return false
  const c = Math.cos(b.yaw)
  const s = Math.sin(b.yaw)
  const lx = dx * c - dz * s
  const lz = dx * s + dz * c
  for (const k in BASE_PARTS) {
    const p = BASE_PARTS[k]
    const ox = Math.max(0, Math.abs(lx - p.x) - p.w / 2)
    const oy = Math.max(0, Math.abs(y - p.y) - p.h / 2)
    const oz = Math.max(0, Math.abs(lz - p.z) - p.d / 2)
    if (ox * ox + oy * oy + oz * oz < r * r) return true
  }
  return false
}

export function createMap(def) {
  const { islands, trenches, seed } = def

  function heightAt(x, z) {
    let h = SEABED
    let n = -1
    for (const isl of islands) {
      const d = Math.hypot(x - isl.x, z - isl.z)
      if (d > isl.r * 1.75) continue
      if (n < 0) n = valueNoise(x / 170, z / 170, seed) * 0.7 + valueNoise(x / 62, z / 62, seed + 1) * 0.3
      const t = 1 - (d / isl.r) * (0.78 + n * 0.44) // 1 at the centre, 0 at the shore
      if (t < -0.35) continue
      let y
      if (t < 0) y = lerp(-2, SEABED, -t / 0.35)
      else {
        y = -2 + smooth(t / 0.12) * 9 // beach
        if (isl.kind === 'mesa') y += (smooth((t - 0.2) / 0.12) * 0.55 + smooth((t - 0.5) / 0.1) * 0.45) * isl.h
        else if (isl.kind === 'volcano') {
          y += Math.pow(smooth((t - 0.1) / 0.95), 1.25) * isl.h * (0.9 + n * 0.2)
          if (t > 0.86) y -= smooth((t - 0.86) / 0.1) * isl.h * 0.24 // crater
        } else y += Math.pow(smooth((t - 0.12) / 0.88), 1.2) * isl.h * (0.55 + n * 0.9)
      }
      if (y > h) h = y
    }
    for (const c of trenches) {
      if (h <= c.floor) break
      const vx = c.bx - c.ax
      const vz = c.bz - c.az
      const t = clamp(((x - c.ax) * vx + (z - c.az) * vz) / (vx * vx + vz * vz), 0, 1)
      const d = Math.hypot(x - c.ax - vx * t, z - c.az - vz * t)
      if (d < c.width) h = lerp(c.floor, h, smooth((d - c.width * 0.5) / (c.width * 0.5)))
    }
    return h
  }

  const bases = placeBases(def.baseTurn)

  // Rocks: arches and sea stacks as capsules.
  const capsules = []
  for (const a of def.arches) {
    const p = archPoints(a)
    for (let i = 1; i < p.length; i++) {
      capsules.push({ ax: p[i - 1].x, ay: p[i - 1].y, az: p[i - 1].z, bx: p[i].x, by: p[i].y, bz: p[i].z, r: a.r })
    }
  }
  for (const s of def.stacks) capsules.push({ ax: s.x, ay: -12, az: s.z, bx: s.x, by: s.h - s.r, bz: s.z, r: s.r })

  // Cloud banks: balls that hide a jet from missile locks.
  const rand = mulberry32(seed + 77)
  const clouds = []
  for (let i = 0; i < def.clouds; i++) {
    const a = ((i + rand() * 0.7) / def.clouds) * Math.PI * 2
    const d = 480 + rand() * 1250
    clouds.push({ x: Math.cos(a) * d, y: 260 + rand() * 330, z: Math.sin(a) * d, r: 85 + rand() * 60 })
  }

  function hits(x, y, z, r) {
    if (y - r < heightAt(x, z)) return true
    for (const c of capsules) {
      if (Math.abs(x - c.ax) > 260 || Math.abs(z - c.az) > 260) continue
      if (segmentDistance(x, y, z, c) < c.r + r) return true
    }
    for (const b of bases) if (hitsBase(b, x, y, z, r)) return true
    return false
  }

  function clear(a, b) {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / 40)
    for (let i = 1; i < n; i++) {
      const t = i / n
      if (lerp(a.y, b.y, t) < heightAt(lerp(a.x, b.x, t), lerp(a.z, b.z, t))) return false
    }
    return true
  }

  // The heading closest to `yaw` that stays out of every base's guns (except base `skip`), whatever
  // the height. Inside their range it leads straight out. nose: where the jet points now. Close
  // to a base, or with the goal right behind it, it passes on that side: no dithering between the two.
  function steerClear(x, z, yaw, nose, skip = -1) {
    const keep = AA.range + 70
    for (const b of bases) {
      if (b.index === skip) continue
      const dx = b.x - x
      const dz = b.z - z
      const dist = Math.hypot(dx, dz)
      if (dist > keep + 650) continue
      const at = yawOf(dx, dz)
      const off = wrapAngle(yaw - at)
      const half = dist > keep ? Math.asin(keep / dist) : Math.min(Math.PI, Math.PI / 2 + (keep - dist) / 60)
      if (Math.abs(off) >= half) continue
      const now = wrapAngle(nose - at)
      const clearly = Math.abs(off) > half * 0.4
      if (dist < keep + 150 && clearly && now * off < 0 && Math.abs(now) > half * 0.85) {
        // Passing on the wrong side already: turn back, but outwards.
        return wrapAngle(nose + Math.sign(now) * 1.2)
      }
      const side = dist < keep + 150 || !clearly ? now || off : off
      return wrapAngle(at + (side < 0 ? -half : half))
    }
    return yaw
  }

  const inCloud = (p) => clouds.some((c) => Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) < c.r)
  function cloudBetween(a, b) {
    for (const c of clouds) {
      const d = segmentDistance(c.x, c.y, c.z, { ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z })
      if (d < c.r * 0.85) return true
    }
    return false
  }

  return { ...def, heightAt, hits, clear, steerClear, inCloud, cloudBetween, capsules, clouds, bases }
}

// Did the move a -> b pass through a stunt gate (a disc facing along its yaw)?
export function crossesGate(g, a, b) {
  const nx = -Math.sin(g.yaw)
  const nz = -Math.cos(g.yaw)
  const da = (a.x - g.x) * nx + (a.z - g.z) * nz
  const db = (b.x - g.x) * nx + (b.z - g.z) * nz
  if (da > 0 === db > 0) return false
  const t = da / (da - db)
  return Math.hypot(lerp(a.x, b.x, t) - g.x, lerp(a.y, b.y, t) - g.y, lerp(a.z, b.z, t) - g.z) < g.r
}


export const CORAL_ISLES = createMap({
  id: 'coral-isles',
  name: 'Coral Isles',
  seed: 11,
  clouds: 15,
  // The volcano in the middle is the landmark.
  islands: [
    { x: 0, z: 0, r: 640, h: 540, kind: 'volcano' },
    { x: -1180, z: -700, r: 400, h: 150, kind: 'mesa' },
    { x: 1020, z: -950, r: 380, h: 175, kind: 'hill' },
    { x: 1230, z: 640, r: 420, h: 135, kind: 'mesa' },
    { x: -960, z: 1020, r: 400, h: 200, kind: 'hill' },
    { x: 60, z: 1470, r: 270, h: 100, kind: 'hill' },
    { x: -80, z: -1480, r: 270, h: 120, kind: 'mesa' },
    { x: -1620, z: 180, r: 170, h: 60, kind: 'hill' },
    { x: 1660, z: -170, r: 160, h: 70, kind: 'hill' },
  ],
  // A canyon cut straight through the volcano's shoulder.
  trenches: [{ ax: 270, az: -900, bx: 270, bz: 900, width: 115, floor: 4 }],
  arches: [
    { x: 1010, z: -170, yaw: 0.35, span: 210, height: 165, r: 17 },
    { x: -960, z: -60, yaw: 0, span: 120, height: 95, r: 12 },
    { x: -985, z: 110, yaw: 0.12, span: 110, height: 85, r: 11 },
    { x: -960, z: 280, yaw: -0.1, span: 120, height: 95, r: 12 },
  ],
  stacks: [
    { x: 560, z: 1130, r: 22, h: 200 },
    { x: 665, z: 1150, r: 19, h: 165 },
    { x: 760, z: 1090, r: 14, h: 90 },
    { x: -430, z: -1080, r: 20, h: 130 },
  ],
  // Low-level stunt routes: fly through every gate of one, in any order.
  routes: [
    { id: 'coral-gate', name: 'Coral Gate', gates: [{ x: 1010, y: 65, z: -170, yaw: 0.35, r: 88 }] },
    {
      id: 'triple-arch',
      name: 'Triple Arch',
      gates: [
        { x: -960, y: 38, z: -60, yaw: 0, r: 52 },
        { x: -985, y: 34, z: 110, yaw: 0.12, r: 48 },
        { x: -960, y: 38, z: 280, yaw: -0.1, r: 52 },
      ],
    },
    {
      id: 'volcano-cut',
      name: 'Volcano Cut',
      gates: [
        { x: 270, y: 50, z: -190, yaw: 0, r: 62 },
        { x: 270, y: 50, z: 190, yaw: 0, r: 62 },
      ],
    },
    { id: 'needles', name: 'The Needles', gates: [{ x: 612, y: 75, z: 1140, yaw: 0.19, r: 48 }] },
  ],
  baseTurn: (8 * Math.PI) / 180, // the bases sit in the gaps between the islands
})
