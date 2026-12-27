// Map builder: one definition gives the client its scenery and the server its collisions.
//   heightAt(x, z)       terrain height, m (sea level is 0), read from `grid`
//   grid                 the heights, baked once: both sides collide with exactly the surface the client draws
//   hits(x, y, z, r, time)  is a ball touching land, a rock or a building? With the time (s, the
//                        server's tick): or a ship?
//   targets              balloons, fuel tanks, cargo to shoot (targets.js)
//   places, ships        buildings (places.js) and ships (ships.js)
//   bases                the five home bases: place, heading, parking spot, solid boxes
//   steerClear(...)      a heading that goes around the bases' guns
//   breakables           what can be destroyed (breakables.js). hits and ray take `gone`: the stage of each
//   ray(o, d, range, time, gone, out)  the first thing a bullet meets
//   clear(a, b)          straight line free of land? (rocks are ignored: they are thin)
//   inCloud(p) / cloudBetween(a, b)
import { clamp, lerp, mulberry32, smooth, wrapAngle, yawOf } from './math.js'
import { AA, BASE } from './tuning.js'
import { buildPlaces } from './places.js'
import { SHIP_KINDS, shipAt, SHIPS } from './ships.js'
import { buildTargets } from './targets.js'
import { BREAKS, BROKEN, buildBreakables } from './breakables.js'

const SEABED = -40
const foot0 = (t) => smooth((t - 0.1) / 0.3) // where the beach ends
export const GRID = { half: 2000, cell: 10 } // m: the baked square, and between two heights
// Corners a, b, c, d in order around a square: is it folded along a-c (or along b-d)?
export const splits = (a, b, c, d) => Math.abs(a - c) < Math.abs(b - d)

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

// Smooth noise with slopes instead of steps, -1..1 or so.
const DIRS = [[1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071], [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071]]
function slopeNoise(x, z, seed) {
  const ix = Math.floor(x)
  const iz = Math.floor(z)
  const fx = x - ix
  const fz = z - iz
  const at = (i, k) => {
    const d = DIRS[Math.floor(hash(ix + i, iz + k, seed) * 8)]
    return d[0] * (fx - i) + d[1] * (fz - k)
  }
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  return lerp(lerp(at(0, 0), at(1, 0), u), lerp(at(0, 1), at(1, 1), u), v) * 1.5
}
// Ridged fractal, 0..1: sharp crests, and finer ridges only where the coarser ones are high, which
// leaves the valleys smooth as if water had worn them.
function ridges(x, z, seed, octaves) {
  let sum = 0
  let size = 0.55
  let keep = 1
  for (let i = 0; i < octaves; i++) {
    let r = 1 - Math.abs(slopeNoise(x, z, seed + i * 13))
    r = r * r * keep
    keep = clamp(r * 1.7, 0, 1)
    sum += r * size
    size *= 0.5
    const t = x * 1.62 - z * 1.18 // turned as well as shrunk, so the octaves do not line up
    z = x * 1.18 + z * 1.62
    x = t
  }
  return clamp(sum, 0, 1)
}

export function segmentDistance(px, py, pz, c) {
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
  return hitsBoxes(b, 0, BASE_PARTS, BASE_REACH, x, y, z, r)
}
// The same for anything made of boxes: at { x, z, yaw }, standing on height y0.
function hitsBoxes(b, y0, parts, far, x, y, z, r, skip) {
  const dx = x - b.x
  const dz = z - b.z
  const reach = far + r
  if (Math.abs(dx) > reach || Math.abs(dz) > reach) return false
  const c = Math.cos(b.yaw)
  const s = Math.sin(b.yaw)
  const lx = dx * c - dz * s
  const lz = dx * s + dz * c
  for (const k in parts) {
    const p = parts[k]
    const ox = Math.max(0, Math.abs(lx - p.x) - p.w / 2)
    const oy = Math.max(0, Math.abs(y - y0 - p.y) - p.h / 2)
    const oz = Math.max(0, Math.abs(lz - p.z) - p.d / 2)
    if (ox * ox + oy * oy + oz * oz < r * r && !skip?.(k)) return true
  }
  return false
}

// Does the ray o + d t, up to `far`, stay further than r from (x, y, z)?
function misses(o, d, x, y, z, r, far) {
  const ex = x - o.x, ey = y - o.y, ez = z - o.z
  const t = clamp(ex * d.x + ey * d.y + ez * d.z, 0, far)
  return (ex - d.x * t) ** 2 + (ey - d.y * t) ** 2 + (ez - d.z * t) ** 2 > r * r
}
// How far along the ray a box starts, Infinity without. at: { x, z, yaw } its axes, y0 their height.
function rayBox(o, d, at, y0, b) {
  const c = Math.cos(at.yaw), s = Math.sin(at.yaw), dx = o.x - at.x, dz = o.z - at.z
  let near = 0, far = Infinity
  const slab = (p, v, half) => {
    if (Math.abs(v) < 1e-9) return Math.abs(p) <= half
    const a = (-half - p) / v, e = (half - p) / v
    near = Math.max(near, Math.min(a, e))
    far = Math.min(far, Math.max(a, e))
    return near <= far
  }
  return slab(dx * c - dz * s - b.x, d.x * c - d.z * s, b.w / 2) && slab(o.y - y0 - b.y, d.y, b.h / 2) && slab(dx * s + dz * c - b.z, d.x * s + d.z * c, b.d / 2) ? near : Infinity
}

export function createMap(def) {
  const { islands, trenches, seed } = def
  const bases = placeBases(def.baseTurn)

  // The land as a formula. Only used to bake the grid: too slow to ask for all the time.
  function shape(x, z) {
    let h = SEABED
    let n = -1
    let ridge = 0
    for (const isl of islands) {
      const dx = x - isl.x
      const dz = z - isl.z
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d > isl.r * 1.75) continue
      if (n < 0) {
        n = valueNoise(x / 170, z / 170, seed) * 0.7 + valueNoise(x / 62, z / 62, seed + 1) * 0.3
        ridge = ridges(x / 260, z / 260, seed + 5, 5)
      }
      const t = 1 - (d / isl.r) * (0.78 + n * 0.44) // 1 at the centre, 0 at the shore
      if (t < -0.35) continue
      let y
      if (t < 0) y = lerp(-2, SEABED, -t / 0.35)
      else {
        y = -2 + smooth(t / 0.12) * 9 // beach
        if (isl.kind === 'mesa') {
          // Two cliffs whose edges the ridges fray into gullies and buttes, cut into ledges.
          const e = t + (ridge - 0.42) * 0.16
          const up = (smooth((e - 0.2) / 0.09) * 0.55 + smooth((e - 0.5) / 0.08) * 0.45) * isl.h
          const ledge = isl.h / 7
          const q = up / ledge
          const f = Math.floor(q)
          y += lerp(up, (f + smooth((q - f - 0.25) / 0.5)) * ledge, 0.7) + ridge * 14 * smooth((t - 0.15) / 0.2)
        } else if (isl.kind === 'flat') y += foot0(t) * 2
        else if (isl.kind === 'peak') {
          // One steep summit, torn into sharp crests.
          const up = Math.pow(smooth((t - 0.08) / 1.02), 1.35)
          y += up * isl.h * (0.72 + n * 0.16) + smooth((t - 0.1) / 0.25) * (ridge - 0.2) * isl.h * (0.75 - up * 0.45)
        } else if (isl.kind === 'volcano') {
          const cone = Math.pow(smooth((t - 0.1) / 0.95), 1.25) * isl.h * (0.9 + n * 0.2)
          // Gullies run straight down the cone: noise over the direction, hardly changing with distance.
          const ux = d > 1 ? dx / d : 0
          const uz = d > 1 ? dz / d : 0
          const worn = ridges(ux * 3.4 + d * 0.0009, uz * 3.4 - d * 0.0007, seed + 90, 4)
          const slope = smooth((t - 0.12) / 0.22) * smooth((0.86 - t) / 0.2)
          y += cone + slope * ((worn - 0.5) * 95 + (ridge - 0.4) * 34)
          if (t > 0.86) y -= smooth((t - 0.86) / 0.1) * isl.h * 0.24 // crater
        } else {
          const foot = smooth((t - 0.1) / 0.3)
          y += Math.pow(smooth((t - 0.1) / 0.9), 1.1) * isl.h * (0.5 + n * 0.3) + foot * (ridge - 0.18) * isl.h * 0.95
        }
        if (y < 1.5 && t > 0.1) y = 1.5 // valleys end above the sea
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
    // A pass in front of every runway, low enough for a jet that climbs out hands off.
    for (const b of h > 8 ? bases : []) {
      const dx = x - b.x
      const dz = z - b.z
      const ahead = -dx * Math.sin(b.yaw) - dz * Math.cos(b.yaw)
      const side = Math.abs(dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw))
      const top = Math.max(8, (ahead - 130) * 0.07)
      if (ahead < 0 || ahead > 1500 || side > 190 || h <= top) continue
      h = lerp(top, h, smooth((side - 60) / 130))
    }
    return h
  }

  const N = GRID.half * 2 / GRID.cell + 1 // points along a side
  const heights = new Float32Array(N * N).fill(SEABED)
  for (const isl of islands) {
    // Only around the islands: the rest is open sea.
    const cell = (v) => clamp(Math.round((v + GRID.half) / GRID.cell), 0, N - 1)
    const reach = isl.r * 1.75
    for (let j = cell(isl.z - reach); j <= cell(isl.z + reach); j++) {
      for (let i = cell(isl.x - reach); i <= cell(isl.x + reach); i++) {
        if (heights[j * N + i] === SEABED) heights[j * N + i] = shape(i * GRID.cell - GRID.half, j * GRID.cell - GRID.half)
      }
    }
  }
  const grid = { heights, n: N, cell: GRID.cell, half: GRID.half }

  // On the triangles themselves, so what you see is what you hit. Each square is split along its
  // flatter diagonal (`splits`), which keeps ridges sharp.
  function heightAt(x, z) {
    const u = (x + GRID.half) / GRID.cell
    const v = (z + GRID.half) / GRID.cell
    if (!(u >= 0 && v >= 0 && u < N - 1 && v < N - 1)) return SEABED
    const i = Math.floor(u)
    const j = Math.floor(v)
    const o = j * N + i
    const a = heights[o]
    const b = heights[o + 1]
    const c = heights[o + N + 1]
    const d = heights[o + N]
    const p = u - i
    const q = v - j
    if (splits(a, b, c, d)) return p > q ? a + (b - a) * p + (c - b) * q : a + (c - d) * p + (d - a) * q
    return p + q < 1 ? a + (b - a) * p + (d - a) * q : c + (d - c) * (1 - p) + (b - c) * (1 - q)
  }

  // Rocks: arches and sea stacks as capsules.
  const capsules = []
  def.arches.forEach((a, arch) => {
    const p = archPoints(a)
    for (let i = 1; i < p.length; i++) {
      capsules.push({ ax: p[i - 1].x, ay: p[i - 1].y, az: p[i - 1].z, bx: p[i].x, by: p[i].y, bz: p[i].z, r: a.r, arch, item: -1 })
    }
  })
  for (const s of def.stacks) capsules.push({ ax: s.x, ay: -12, az: s.z, bx: s.x, by: s.h - s.r, bz: s.z, r: s.r, arch: -1, item: -1 })

  // Cloud banks: balls that hide a jet from missile locks.
  const rand = mulberry32(seed + 77)
  const clouds = []
  for (let i = 0; i < def.clouds; i++) {
    const a = ((i + rand() * 0.7) / def.clouds) * Math.PI * 2
    const d = 480 + rand() * 1250
    clouds.push({ x: Math.cos(a) * d, y: 260 + rand() * 330, z: Math.sin(a) * d, r: 85 + rand() * 60 })
  }

  const places = buildPlaces(def, heightAt)
  const at = { x: 0, z: 0, yaw: 0 }
  const whole = new Uint8Array(1024)
  const parts = { places, islands, arches: def.arches, ships: SHIPS, capsules, heightAt }
  const { items: breakables, shipItems } = buildBreakables(parts)
  // Is item i out of the way?
  const open = (gone, i) => i >= 0 && gone[i] === BROKEN && !BREAKS[breakables[i].kind].core
  function hits(x, y, z, r, time, gone = whole) {
    if (y - r < heightAt(x, z)) return true
    for (const c of capsules) {
      if (Math.abs(x - c.ax) > 260 || Math.abs(z - c.az) > 260) continue
      if (segmentDistance(x, y, z, c) < c.r + r && !open(gone, c.item)) return true
    }
    for (const b of bases) if (hitsBase(b, x, y, z, r)) return true
    for (const p of places) if (hitsBoxes(p, p.y0, p.parts, 62, x, y, z, r, (k) => open(gone, p.items[k]))) return true
    if (time !== undefined && y < 40 + r) {
      for (let i = 0; i < SHIPS.length; i++) {
        const s = SHIPS[i]
        if (open(gone, shipItems[i])) continue
        // Its whole circle is out of reach: no need to know where it is.
        const kind = SHIP_KINDS[s.kind]
        if (Math.abs(Math.hypot(x - s.x, z - s.z) - s.r) > kind.reach + r) continue
        if (hitsBoxes(shipAt(s, time, at), 0, kind.parts, kind.reach, x, y, z, r)) return true
      }
    }
    return false
  }

  // The first thing on the way from o along the unit vector d. out: { t: m, item, what }, what: '' nothing,
  // 'item' (item = its number), 'solid', 'land' or 'sea'. ground: look for land and sea, too.
  const spot = { x: 0, z: 0, yaw: 0 }
  function ray(o, d, range, time, gone, out, ground = true) {
    out.t = range
    out.item = -1
    out.what = ''
    const see = (t, what, item) => {
      if (t >= out.t) return
      out.t = t
      out.what = what
      out.item = item
    }
    for (const it of breakables) {
      if (it.arch >= 0 || open(gone, it.index)) continue
      let at = it
      if (it.ship >= 0) at = shipAt(SHIPS[it.ship], time, spot)
      if (misses(o, d, at.x, it.y + it.mid, at.z, it.r, out.t)) continue
      for (const b of it.boxes) see(rayBox(o, d, at, it.y, b), 'item', it.index)
    }
    // What always stays: quays and bases.
    for (const p of places) if (!misses(o, d, p.x, p.y0, p.z, 90, out.t)) p.parts.forEach((b, k) => { if (p.items[k] < 0) see(rayBox(o, d, p, p.y0, b), 'solid', -1) })
    for (const b of bases) if (!misses(o, d, b.x, 20, b.z, 150, out.t)) for (const k in BASE_PARTS) see(rayBox(o, d, b, 0, BASE_PARTS[k]), 'solid', -1)
    for (const c of capsules) {
      if (open(gone, c.item)) continue
      const far = Math.hypot(c.bx - c.ax, c.by - c.ay, c.bz - c.az) / 2 + c.r
      if (misses(o, d, (c.ax + c.bx) / 2, (c.ay + c.by) / 2, (c.az + c.bz) / 2, far, out.t)) continue
      for (let t = 0, k = 0; k < 40 && t < out.t; k++) {
        const gap = segmentDistance(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t, c) - c.r
        if (gap < 0.4) {
          see(t, c.item >= 0 ? 'item' : 'solid', c.item)
          break
        }
        t += gap
      }
    }
    if (!ground) return out
    if (d.y < 0 && o.y > 0) {
      const t = -o.y / d.y
      if (t < out.t && heightAt(o.x + d.x * t, o.z + d.z * t) < 0) see(t, 'sea', -1)
    }
    const under = (t) => o.y + d.y * t < heightAt(o.x + d.x * t, o.z + d.z * t)
    for (let t = 0, last = 0; t < out.t; last = t) {
      t = Math.min(t + 18, out.t)
      if (!under(t)) continue
      for (let k = 0; k < 6; k++) {
        const m = (last + t) / 2
        if (under(m)) t = m
        else last = m
      }
      see(t, 'land', -1)
      break
    }
    return out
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

  const targets = buildTargets({ places, bases, islands, ships: SHIPS, heightAt })

  return { ...def, grid, targets, breakables, shipItems, heightAt, hits, ray, clear, steerClear, inCloud, cloudBetween, capsules, clouds, bases, places, ships: SHIPS }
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
  places: [
    { kind: 'lighthouse', island: 7, angle: 2.4, inland: 12 },
    { kind: 'lighthouse', island: 2, angle: -0.5, inland: 12 },
    { kind: 'lighthouse', island: 5, angle: 1.9, inland: 12 },
    { kind: 'harbour', island: 4, angle: 3.6 },
    { kind: 'harbour', island: 3, angle: 0.35 },
    { kind: 'radar', x: -1180, z: -700 },
    { kind: 'radar', x: -80, z: -1480, yaw: 2 },
    { kind: 'turbine', x: 1160, z: 600, yaw: 0.6 },
    { kind: 'turbine', x: 1240, z: 680, yaw: 0.6 },
    { kind: 'turbine', x: 1310, z: 590, yaw: 0.6 },
  ],
  baseTurn: (8 * Math.PI) / 180, // the bases sit in the gaps between the islands
})
