// Ships sail in circles on open water. Where each one is follows from the time alone (the server's
// tick), so nothing about them is ever sent. Bow to -z, like the jets' noses.
//   parts: solid boxes in the ship's own axes: x, y (middle), z, w, h, d
export const SHIP_KINDS = {
  carrier: { reach: 82, parts: [{ x: 0, y: 7, z: 0, w: 34, h: 18, d: 150 }, { x: 13, y: 24, z: 12, w: 8, h: 18, d: 24 }] },
  cargo: { reach: 54, parts: [{ x: 0, y: 4, z: 0, w: 19, h: 12, d: 96 }, { x: 0, y: 15, z: -8, w: 17, h: 10, d: 60 }, { x: 0, y: 18, z: 37, w: 16, h: 17, d: 11 }] },
  patrol: { reach: 21, parts: [{ x: 0, y: 2, z: 0, w: 8, h: 6, d: 38 }, { x: 0, y: 7.5, z: 3, w: 6, h: 6, d: 11 }] },
  sail: { reach: 9, parts: [{ x: 0, y: 1.2, z: 0, w: 5, h: 4, d: 16 }] },
}
// x, z, r: the circle. speed: m/s, negative = clockwise seen from above. No two circles meet.
export const SHIPS = [
  { kind: 'carrier', x: -300, z: -1620, r: 780, speed: 9, start: 0 },
  { kind: 'cargo', x: 300, z: 1560, r: 750, speed: 7, start: 1.3 },
  { kind: 'cargo', x: 1140, z: -960, r: 630, speed: -7.5, start: 2.6 },
  { kind: 'cargo', x: -1800, z: 180, r: 480, speed: 6.5, start: 3.9 },
  { kind: 'patrol', x: -300, z: -1620, r: 630, speed: 17, start: 5.2 },
  { kind: 'patrol', x: -960, z: 1860, r: 330, speed: -15, start: 0.22 },
  { kind: 'patrol', x: 1500, z: 1440, r: 330, speed: 16, start: 1.52 },
  { kind: 'sail', x: -2100, z: -600, r: 240, speed: 5, start: 2.82 },
  { kind: 'sail', x: -1860, z: -1080, r: 240, speed: -4.5, start: 4.12 },
  { kind: 'sail', x: -1620, z: 1440, r: 240, speed: 5, start: 5.42 },
  { kind: 'sail', x: -960, z: 1860, r: 240, speed: 4, start: 0.44 },
]

// Where a ship is after `time` seconds, written into out: { x, z, yaw }.
export function shipAt(ship, time, out) {
  const w = ship.start + ((ship.speed / ship.r) * time) % (Math.PI * 2)
  out.x = ship.x + Math.cos(w) * ship.r
  out.z = ship.z + Math.sin(w) * ship.r
  // Along the circle: the direction of (-sin, cos), turned round when it goes the other way.
  const k = Math.sign(ship.speed)
  out.yaw = Math.atan2(Math.sin(w) * k, -Math.cos(w) * k)
  return out
}
