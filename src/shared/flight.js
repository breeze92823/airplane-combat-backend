// The arcade flight model: one deterministic step per input. The client predicts with it and the
// server decides with it. test/flight-vectors.json (both repos) pins its results.
import { AA, ARENA, BASE, BTN, FLIGHT, GROUND, GUN, LANDING, LAUNCH, STEP, WATER } from './tuning.js'
import { BASE_PARK, baseDistance, baseToWorld, CORAL_ISLES } from './map.js'
import { clamp, forward, lerp, smooth, wrapAngle, yawOf } from './math.js'

// Everything a step reads or writes, in wire order (packFlight / unpackFlight).
export const FLIGHT_FIELDS = [
  'x', 'y', 'z', 'yaw', 'pitch', 'yawRate', 'pitchRate', 'roll', 'speed',
  'boost', 'boostLock', 'rollT', 'rollDir', 'rollWait',
  'heat', 'hot', 'shotWait', 'auto', 'ground', 'home',
  'kSpeed', 'kTurn', 'kTank', 'kMove',
]

export function createFlight(x = 0, y = 300, z = 0, yaw = 0, pitch = 0, ground = GROUND.AIR, home = 0) {
  return {
    x, y, z, yaw, pitch,
    yawRate: 0, pitchRate: 0, roll: 0, speed: ground ? 0 : FLIGHT.cruise,
    boost: 1, boostLock: 0, // tank 0..1; 1 = ran dry, let go first
    rollT: 0, rollDir: 0, rollWait: 0, // barrel roll: s left, +1 = right, s until the next
    heat: 0, hot: 0, shotWait: 0, // guns
    auto: 0, // 1 = outside the arena, the autopilot is turning back
    ground, // GROUND: standing on the runway, taking off, landing or flying
    home, // index of the own base
    touch: 0, // m/s downwards when this step touched the sea, else 0. Worked out by both sides, never sent
    kMove: 1, // all speeds, times (an event may change it)
    kSpeed: 1, kTurn: 1, kTank: 1, // this jet's boost speed, turn rate and boost tank, times the usual (jets.js)
  }
}

export const packFlight = (s) => FLIGHT_FIELDS.map((k) => s[k])
export function unpackFlight(a, out) {
  for (let i = 0; i < FLIGHT_FIELDS.length; i++) out[FLIGHT_FIELDS[i]] = a[i]
  return out
}
export function copyFlight(from, to) {
  for (const k of FLIGHT_FIELDS) to[k] = from[k]
  return to
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v)

// A client's input message with every value clamped, or null when it is malformed.
export function cleanInput(m) {
  if (!m || typeof m !== 'object') return null
  if (!Number.isInteger(m.seq) || m.seq < 0 || m.seq > 4294967295) return null
  if (!finite(m.aimYaw) || !finite(m.aimPitch) || !finite(m.throttle) || !finite(m.roll)) return null
  if (!Number.isInteger(m.buttons)) return null
  return {
    seq: m.seq,
    aimYaw: wrapAngle(m.aimYaw % (Math.PI * 2)),
    aimPitch: clamp(m.aimPitch, -FLIGHT.maxPitch, FLIGHT.maxPitch),
    throttle: Math.sign(m.throttle),
    roll: Math.sign(m.roll),
    buttons: m.buttons & 31,
    view: finite(m.view) ? m.view : 0, // server tick the shooter was looking at
  }
}

// Top turn rate (rad/s) at a speed.
export function turnRate(speed) {
  const F = FLIGHT
  if (speed <= F.cruise) return lerp(F.turnBrake, F.turnCruise, clamp((speed - F.brake) / (F.cruise - F.brake), 0, 1))
  return lerp(F.turnCruise, F.turnBoost, clamp((speed - F.cruise) / (F.boost - F.cruise), 0, 1))
}

export const isBoosting = (s, input) => !s.ground && !s.auto && input.throttle > 0 && !s.boostLock && s.boost > 0

const dir = { x: 0, y: 0, z: 0 }

// One step of the automatic landing. It holds no state of its own: the place decides what comes next,
// and a bad approach goes around.
function stepLanding(s) {
  const L = LANDING
  const b = CORAL_ISLES.bases[s.home]
  const c = Math.cos(b.yaw)
  const n = Math.sin(b.yaw)
  let x = (s.x - b.x) * c - (s.z - b.z) * n
  let z = (s.x - b.x) * n + (s.z - b.z) * c
  const place = () => {
    const w = baseToWorld(b, x, z)
    s.x = w.x
    s.z = w.z
  }

  if (s.y === BASE.parkY) {
    // Rolling out on the deck.
    const left = z - BASE_PARK.z
    s.speed = Math.min(s.speed, Math.sqrt(2 * L.brake * Math.max(0, left)))
    if (left < 0.3) {
      x = BASE_PARK.x
      z = BASE_PARK.z
      place()
      Object.assign(s, { yaw: b.yaw, pitch: 0, roll: 0, yawRate: 0, pitchRate: 0, speed: 0, boost: 1, boostLock: 0, heat: 0, hot: 0, ground: GROUND.PARKED })
      return
    }
    z -= s.speed * STEP
    x += (BASE_PARK.x - x) * 0.15
    s.yaw = wrapAngle(s.yaw + wrapAngle(b.yaw - s.yaw) * 0.3)
    s.pitch *= 0.75
    s.roll *= 0.75
    place()
    return
  }

  const run = z - L.touch // m to the deck
  const slope = BASE.parkY + Math.max(0, run) * L.slope
  const off = wrapAngle(s.yaw - b.yaw)
  const lined = z > L.far || (run > 0 && Math.abs(off) < 1.2 && Math.abs(x) < run * 0.6 + 3 && s.y < slope + run * 0.5 + 4)
  const want = lined
    ? clamp(x * 0.025, -1.1, 1.1) // left of the runway heading when right of the line
    : yawOf((x < 0 ? -L.side : L.side) - x, L.far + 90 - z)
  const turn = clamp(wrapAngle(want - off), -L.turn * STEP, L.turn * STEP)
  s.yaw = wrapAngle(s.yaw + turn)
  s.roll += ((turn / (L.turn * STEP)) * 0.9 - s.roll) * 0.14
  const top = lined && z <= L.far ? L.touchSpeed : L.speed
  s.speed += clamp(top - s.speed, -FLIGHT.decel * STEP, FLIGHT.accel * STEP)

  const heading = s.yaw - b.yaw
  let climb = ((lined ? slope : L.height) - s.y) * 1.5
  if (lined && run > 0) climb -= Math.cos(heading) * s.speed * L.slope
  climb = clamp(climb, -60, 45)
  s.y += climb * STEP
  s.pitch += (clamp(Math.atan2(climb, s.speed) * 0.7 + 0.04, -0.5, 0.4) - s.pitch) * 0.12
  x -= Math.sin(heading) * s.speed * STEP
  z -= Math.cos(heading) * s.speed * STEP
  place()
  if (lined && z <= L.touch) {
    s.y = BASE.parkY // wheels down
    s.speed = Math.min(s.speed, L.touchSpeed)
  }
}

// On the runway: wait for LAUNCH, then roll, lift off and climb clear before handing over the stick.
function stepGround(s, input) {
  if (s.ground === GROUND.LANDING) return stepLanding(s)
  if (s.ground === GROUND.PARKED) {
    if (!(input.buttons & BTN.LAUNCH)) return
    s.ground = GROUND.ROLLING
  }
  s.speed = Math.min(FLIGHT.cruise, s.speed + LAUNCH.accel * STEP)
  if (s.speed >= LAUNCH.liftSpeed) s.pitch += (LAUNCH.climb - s.pitch) * LAUNCH.ease
  forward(s.yaw, s.pitch, dir)
  s.x += dir.x * s.speed * STEP
  s.y += dir.y * s.speed * STEP
  s.z += dir.z * s.speed * STEP
  if (s.y >= BASE.parkY + LAUNCH.clear) s.ground = GROUND.AIR
}

// Advances `s` by STEP seconds. Returns true when the guns fire a shot this step.
export function stepFlight(s, input) {
  const F = FLIGHT
  s.touch = 0
  // LAND works anywhere the own base's guns reach.
  if (!s.ground && input.buttons & BTN.LAND && baseDistance(CORAL_ISLES.bases[s.home], s) < AA.range) {
    s.ground = GROUND.LANDING
    s.rollT = s.rollWait = s.auto = 0
  }
  if (s.ground) {
    stepGround(s, input)
    return false
  }

  // Outside the arena the autopilot takes the stick until the jet is back in, around any base.
  const range = Math.hypot(s.x, s.z)
  if (range > ARENA.turnBack) s.auto = 1
  else if (range < ARENA.release) s.auto = 0
  const aimYaw = s.auto ? CORAL_ISLES.steerClear(s.x, s.z, yawOf(-s.x, -s.z), s.yaw) : input.aimYaw
  const aimPitch = s.auto ? (s.y < 70 ? 0.3 : 0.04) : clamp(input.aimPitch, -F.maxPitch, F.maxPitch)

  // Throttle and boost tank.
  let want = F.cruise
  if (isBoosting(s, input)) {
    want = F.boost * s.kSpeed
    s.boost -= STEP / (F.boostSeconds * s.kTank)
    if (s.boost <= 0) {
      s.boost = 0
      s.boostLock = 1
    }
  } else {
    if (!s.auto && input.throttle < 0) want = F.brake
    s.boost = Math.min(1, s.boost + STEP / F.boostRefill)
    if (input.throttle <= 0 && s.boost >= F.boostRestart) s.boostLock = 0
  }
  want = want * s.kMove - Math.sin(s.pitch) * F.climbDrag
  s.speed = want > s.speed ? Math.min(want, s.speed + F.accel * STEP) : Math.max(want, s.speed - F.decel * STEP)

  // Turn toward the aim: full rate far away, easing in close.
  const cosP = Math.max(0.17, Math.cos(s.pitch))
  const errYaw = wrapAngle(aimYaw - s.yaw) * cosP
  const errPitch = aimPitch - s.pitch
  const err = Math.hypot(errYaw, errPitch)
  const top = turnRate(s.speed) * s.kTurn
  const k = err > 1e-6 ? Math.min(top, err * F.turnGain) / err : 0
  s.yawRate += (errYaw * k - s.yawRate) * F.turnEase
  s.pitchRate += (errPitch * k - s.pitchRate) * F.turnEase
  s.yaw = wrapAngle(s.yaw + (s.yawRate / cosP) * STEP)
  s.pitch = clamp(s.pitch + s.pitchRate * STEP, -F.maxPitch, F.maxPitch)
  s.roll += ((s.yawRate / F.turnCruise) * F.bank - s.roll) * F.bankEase

  // Barrel roll: a quick sidestep.
  let side = 0
  if (s.rollT > 0) {
    side = Math.sin((1 - s.rollT / F.rollSeconds) * Math.PI) * F.rollDash * s.rollDir
    s.rollT = Math.max(0, s.rollT - STEP)
    if (s.rollT === 0) s.rollWait = F.rollCooldown
  } else if (s.rollWait > 0) s.rollWait = Math.max(0, s.rollWait - STEP)
  else if (input.roll !== 0 && !s.auto) {
    s.rollT = F.rollSeconds
    s.rollDir = input.roll > 0 ? 1 : -1
  }

  forward(s.yaw, s.pitch, dir)
  s.x += (dir.x * s.speed + Math.cos(s.yaw) * side) * STEP
  s.y += dir.y * s.speed * STEP
  s.z += (dir.z * s.speed - Math.sin(s.yaw) * side) * STEP

  // The sea throws a jet back up and slows it down; what that does to it is the server's business.
  // Over land the ground stops it first. The sky has a lid.
  const low = seaUnder(s)
  if (s.y < low && CORAL_ISLES.heightAt(s.x, s.z) < 0) {
    s.touch = Math.max(0.1, -dir.y * s.speed)
    s.y = low
    s.speed = Math.max(F.brake * 0.8, s.speed * (1 - Math.min(0.4, WATER.drag + s.touch * WATER.dragPerSpeed)))
    s.pitch = Math.max(s.pitch, 0.05 + Math.min(0.12, s.touch * 0.006))
    s.pitchRate = Math.max(s.pitchRate, 0)
    s.roll *= 0.8
  } else if (s.y > F.ceiling) {
    s.y = F.ceiling
    if (s.pitch > 0) s.pitch *= 0.9
  }

  // Guns: rate of fire and heat.
  let shot = false
  if (s.shotWait > 0) s.shotWait--
  if (input.buttons & BTN.FIRE && !s.hot && !s.auto) {
    s.heat += STEP / GUN.overheat
    if (s.heat >= 1) {
      s.heat = 1
      s.hot = 1
    }
    if (s.shotWait === 0) {
      s.shotWait = GUN.stepsPerShot
      shot = true
    }
  } else {
    s.heat = Math.max(0, s.heat - STEP / (s.hot ? GUN.hotCool : GUN.cool))
    if (s.heat === 0) s.hot = 0
  }
  return shot
}

// The height at which a jet with this bank touches the sea.
export const seaUnder = (s) => WATER.belly + WATER.wing * Math.abs(Math.sin(s.roll))

// Roll to draw: the bank plus the spin of a barrel roll in progress.
export function drawnRoll(s) {
  if (s.rollT <= 0) return s.roll
  return s.roll - s.rollDir * Math.PI * 2 * smooth(1 - s.rollT / FLIGHT.rollSeconds)
}
