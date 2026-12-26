// Gameplay numbers shared by the client and the server. src/shared/ is byte-identical in both
// repos: edit it in the client repo, then run `npm run sync` there. No Three.js imports here.
const rad = (d) => (d * Math.PI) / 180

export const TICK_RATE = 30 // simulation steps (and client inputs) per second
export const STEP = 1 / TICK_RATE // s
export const PATCH_MS = 50 // server state is sent at 20 Hz

// Bits of input.buttons.
export const BTN = { FIRE: 1, MISSILE: 2, FLARE: 4 }

export const FLIGHT = {
  cruise: 120, // m/s
  brake: 75,
  boost: 200,
  accel: 75, // m/s^2 speeding up
  decel: 60, // m/s^2 slowing down
  climbDrag: 14, // m/s lost pointing straight up (gained pointing down)
  turnCruise: rad(75), // rad/s
  turnBrake: rad(98),
  turnBoost: rad(54),
  turnGain: 5, // 1/s: how hard the nose chases the aim when it is nearly there
  turnEase: 0.34, // fraction of the way the turn rate moves to its target each step
  maxPitch: rad(80),
  bank: rad(68), // roll at full turn rate
  bankEase: 0.16, // per step
  boostSeconds: 4, // full tank
  boostRefill: 8, // s from empty to full
  boostRestart: 0.12, // tank level needed to boost again after running dry
  rollSeconds: 0.62, // barrel roll
  rollCooldown: 0.9, // s after a roll ends
  rollDash: 75, // m/s peak sidestep
  waterFloor: 5, // m: jets skim the sea, they never crash into it
  ceiling: 1000, // m
}

export const GUN = {
  stepsPerShot: 3, // 10 shots/s at 30 steps/s
  damage: 6,
  range: 700, // m
  overheat: 3, // s of continuous fire
  cool: 1.6, // s from hot to cold while not firing
  hotCool: 2.2, // s locked out after overheating
  gimbal: rad(14), // the guns follow the aim this far off the nose
  spread: rad(1.0), // standard deviation per axis; range is what makes shots miss
  hitRadius: 6.5, // m, a jet's size for bullets
}

export const MISSILE = {
  damage: 45,
  carried: 2,
  reload: 8, // s each
  lockTime: 1.2, // s
  lockCone: rad(12.5), // half angle: a 25 degree cone
  lockRange: 900, // m
  lockGrace: 0.25, // s the target may leave the cone before the lock drops
  speed: 290, // m/s
  turn: rad(62), // rad/s
  life: 6.5, // s
  fuse: 11, // m
}

export const FLARE = { cooldown: 12, immune: 1.5 } // s

export const HEALTH = { max: 100, regen: 8, regenDelay: 6 } // hp/s after s without damage
export const PROTECT = { spawn: 3, comeback: 5 } // s of spawn protection
export const RESPAWN = { delay: 3 } // s (the Bloxity death screen replaces this in Phase 2)
export const JET_RADIUS = 4 // m, against terrain and rocks

// Aim assist half angles. The server applies the same limits.
export const ASSIST = { desktop: rad(2.5), touch: rad(4) }

// The server rewinds targets to what the shooter saw: up to 200 ms of latency on top of the
// 100 ms other jets are drawn in the past.
export const INTERP_MS = 100
export const REWIND_TICKS = 9
export const EXTRAPOLATE_MS = 200

export const ARENA = { warn: 1950, turnBack: 2200, release: 1900 } // m from the centre

export const SCORE = {
  takedown: 100,
  botTakedown: 60,
  assist: 50,
  assistDamage: 25, // damage needed for an assist...
  assistWindow: 10, // ...within this many s
  payback: 50,
  bounty: 100,
  bountyStreak: 5,
  closeCall: 10,
  stunt: 25,
  creditWindow: 5, // s a crash still counts for the last attacker
}
export const STREAKS = [3, 5, 8, 12]
export const CLOSE = { ground: 9, jet: 24, minSpeed: 100, cooldown: 5, survive: 0.6 }

export const FILL_PILOTS = 10 // bots fill the room to this many
