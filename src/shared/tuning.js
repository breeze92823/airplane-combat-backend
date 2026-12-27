// Gameplay numbers shared by the client and the server. src/shared/ is byte-identical in both
// repos: edit it in the client repo, then run `npm run sync` there. No Three.js imports here.
const rad = (d) => (d * Math.PI) / 180

export const TICK_RATE = 30 // simulation steps (and client inputs) per second
export const STEP = 1 / TICK_RATE // s
export const PATCH_MS = 50 // server state is sent at 20 Hz

// Bits of input.buttons.
export const BTN = { FIRE: 1, MISSILE: 2, FLARE: 4, LAUNCH: 8, LAND: 16 }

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
  ceiling: 1000, // m
}

// The sea. A jet touches it with its belly, or with the lower wingtip in a bank: that costs speed and
// health and throws it up a little. Going down faster than `crash` ends the flight.
export const WATER = {
  belly: 2.2, // m under the middle of the jet, with the waves
  wing: 6.5, // m the tip hangs lower in a full bank
  crash: 26, // m/s downwards: 12 degrees at cruise speed, 7 when boosting
  hurt: 8, // health for a touch...
  perSpeed: 1.4, // ...and for every m/s downwards
  every: 0.25, // s between two touches that hurt
  drag: 0.05, // of the speed lost with a touch, and...
  dragPerSpeed: 0.008, // ...with every m/s downwards
}

// flight state `ground`: in the air, waiting on the runway, taking off or landing (the
// jet steers itself in both).
export const GROUND = { AIR: 0, PARKED: 1, ROLLING: 2, LANDING: 3 }
export const LAUNCH = {
  accel: 60, // m/s^2 along the runway
  liftSpeed: 85, // m/s the nose comes up at
  climb: rad(14), // pitch of the climb-out
  ease: 0.09, // fraction of the way the nose moves to it each step
  clear: 14, // m climbed before the player takes over
}

// The automatic landing, in the base's own axes (the runway points to -z): out behind the base on one
// side, a turn onto the centre line, down the glide slope, and a hard stop on the parking spot.
export const LANDING = {
  turn: 1.9, // rad/s
  speed: 95, // m/s in the pattern
  touchSpeed: 75, // m/s on the slope
  brake: 85, // m/s^2 on the deck
  height: 90, // m, clear of the tower
  side: 150, // m beside the centre line on the way out
  far: 330, // m behind the middle of the base where it may turn in
  touch: 126, // m behind the middle: the rear edge of the deck
  slope: 0.2,
}

// Home bases (map.js places them). Their deck is a box on the water, long side along the runway.
export const BASE = {
  count: 5, // one per player: ROOM_MAX_CLIENTS in the server's constants.ts has to be the same (tested)
  ring: 2050, // m from the centre: open sea, and the whole base stays inside the arena
  deck: 14, // m, height of the deck above the sea
  parkY: 16.9, // m, a jet standing on its wheels
}

// Anti-aircraft guns around a base. Inside `range` strangers are shot down, and the owner is safe
// but cannot shoot. Distances are from the middle of the deck, upwards too.
export const AA = {
  warn: 800, // m
  range: 450, // m
  damage: 10, // per burst...
  every: 6, // ...steps: a healthy jet lasts 2 s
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
export const PROTECT = { spawn: 3, comeback: 5 } // s of protection, counted from leaving the own base
// A pilot's very first flight: people cannot hurt them for so many s in the air, or until they hurt a person.
export const NOVICE = 60
export const RESPAWN = { delay: 3 } // s (the Bloxity death screen replaces this in Phase 2)
export const JET_RADIUS = 4 // m, against terrain and rocks

// Aim assist half angles. The server applies the same limits.
export const ASSIST = { desktop: rad(2.5), touch: rad(4) }

// The server rewinds targets to what the shooter saw: up to 200 ms of latency on top of the
// 100 ms other jets are drawn in the past.
export const INTERP_MS = 100
export const REWIND_TICKS = 9
export const EXTRAPOLATE_MS = 200

export const ARENA = { warn: 2450, turnBack: 2700, release: 2400 } // m from the centre

export const SCORE = {
  takedown: 100,
  botTakedown: 60,
  wingTakedown: 30, // somebody's duplicate
  wingShare: 0.5, // of the points when your own duplicate gets the takedown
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
// Money, earned by fighting only. Separate from the score, which also counts style.
export const CASH = {
  takedown: 100,
  botTakedown: 60,
  wingTakedown: 30, // somebody's duplicate
  assist: 50,
  wingShare: 0.5, // of the pay when your own duplicate gets the takedown
  // The 1st, 2nd, 3rd... time the same person pays you within `repeatWindow`, then nothing: friends
  // cannot farm each other. Bots always pay in full.
  repeat: [1, 0.5, 0.25],
  repeatWindow: 300, // s
  round: 150, // taking part, for whoever flew ROUND.minFlown s of it
  win: 300, // on top, for the highest score
  bossPart: 60, // for everybody who shot at a part of the airship that is now gone
  boss: 500, // for everybody with a share in bringing it down
  bossFinal: 200, // on top, for the last hit
}
// Play never stops: no timer, no results. The airship comes by itself and leaves again.
export const ENDLESS = {
  payEvery: 5, // minutes in the air...
  pay: 200, // ...for which everybody gets this
  bossEvery: 600, // s between two visits of the airship
  bossStay: 240, // s it stays
  bossGrace: 5, // s after it appears in which nobody crashes into it
}
// Rounds, switched off for now (`on`): a round, its results, and the next one in the same room.
export const ROUND = {
  on: false,
  play: 270, // s
  rush: 45, // the last s of it: double score
  results: 20,
  minFlown: 60,
}
// While an ad covers a player's screen: the autopilot flies, nobody can hurt them and they earn nothing.
export const HOLD = { quiet: 5, max: 90 } // s without combat before it starts, s it lasts at most
export const STREAKS = [3, 5, 8, 12]
export const CLOSE = { ground: 9, jet: 24, minSpeed: 100, cooldown: 5, survive: 0.6 }

// The two duplicates of every player: guns only, flown by the server.
export const WING = {
  count: 2,
  health: 60,
  spread: 2.8, // times the normal gun spread
  respawn: 20, // s
  leash: 1300, // m from the leader: further out they let their target go
  assist: 6, // s they remember who hit their leader, or whom the leader hit
}
export const MAX_CHASERS = 3 // server-flown jets hunting one player at a time

export const FILL_PILOTS = BASE.count // bots fill the room to this many
