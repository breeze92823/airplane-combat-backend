// Buildings that jets can hit: where they stand and their solid boxes, in each place's own axes
// (-z looks out to sea). y0 is the ground they stand on. The client draws around these boxes.
import { yawOf } from './math.js'

export const PLACE_PARTS = {
  lighthouse: [{ x: 0, y: 17, z: 0, w: 8, h: 46, d: 8 }],
  radar: [{ x: 0, y: 4, z: 6, w: 22, h: 16, d: 14 }, { x: 0, y: 22, z: 6, w: 15, h: 18, d: 12 }],
  turbine: [{ x: 0, y: 22, z: 0, w: 3.4, h: 56, d: 3.4 }],
  harbour: [
    { x: 0, y: 0, z: -14, w: 96, h: 7, d: 52 },
    { x: -26, y: 17, z: -30, w: 8, h: 28, d: 8 }, { x: -26, y: 31, z: -40, w: 4, h: 5, d: 46 },
    { x: 26, y: 17, z: -30, w: 8, h: 28, d: 8 }, { x: 26, y: 31, z: -40, w: 4, h: 5, d: 46 },
    { x: -30, y: 9, z: 0, w: 26, h: 12, d: 15 }, { x: 24, y: 9, z: 0, w: 30, h: 12, d: 15 },
  ],
}

// def.places: { kind, island, angle } on the shore, or { kind, x, z } anywhere.
export function buildPlaces(def, heightAt) {
  return def.places.map((p) => {
    let { x, z } = p
    let yaw = p.yaw ?? 0
    if (p.island !== undefined) {
      const isl = def.islands[p.island]
      const cx = Math.cos(p.angle)
      const cz = Math.sin(p.angle)
      let d = isl.r * 1.5
      while (d > 20 && heightAt(isl.x + cx * d, isl.z + cz * d) < 1) d -= 5
      d -= p.inland ?? 0
      x = isl.x + cx * d
      z = isl.z + cz * d
      yaw = yawOf(cx, cz)
    }
    return { kind: p.kind, x, z, yaw, y0: p.kind === 'harbour' ? 0 : heightAt(x, z), tone: p.tone ?? 0, parts: p.parts ?? PLACE_PARTS[p.kind] }
  })
}
