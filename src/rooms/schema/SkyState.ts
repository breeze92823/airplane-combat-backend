import { schema, t, type SchemaType } from "@colyseus/schema";

// What everybody sees. Private numbers (ammo, locks, exact flight state) go to their owner in the
// `me` message instead (SkyRoom.ts).
export const PilotState = schema(
  {
    name: t.string().default(""),
    user: t.string().default(""), // Bloxity user id: chat messages come with it
    bot: t.boolean().default(false),
    leader: t.string().default(""), // a duplicate: whose. It has its leader's name
    base: t.uint8().default(0), // which home base is theirs (index in map.bases)
    jet: t.uint8().default(0), // index in shared/jets.js
    maxHp: t.uint8().default(100),
    level: t.uint8().default(1),
    prestige: t.uint8().default(0),
    // Cosmetics: place in shared/looks.js from 1, 0 = none (the colours of the base).
    paint: t.uint8().default(0),
    trail: t.uint8().default(0),
    boom: t.uint8().default(0),
    title: t.uint8().default(0),
    x: t.float32().default(0),
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    pitch: t.float32().default(0),
    roll: t.float32().default(0),
    speed: t.float32().default(0),
    flags: t.uint8().default(0), // FLAG bits
    hp: t.uint8().default(0),
    score: t.uint32().default(0),
    kills: t.uint16().default(0),
    deaths: t.uint16().default(0),
    streak: t.uint16().default(0),
    wounds: t.uint16().default(0), // how bad each part looks, and which was hit last (shared/damage.js)
    life: t.uint16().default(0), // +1 per spawn, so nobody draws a jet gliding to its new place
  },
  "PilotState",
);
export type PilotState = SchemaType<typeof PilotState>;

export const FLAG = { ALIVE: 1, FIRING: 2, BOOSTING: 4, PROTECTED: 8, BRAKING: 16, GROUND: 32 };

export const MissileState = schema(
  {
    owner: t.string().default(""),
    target: t.string().default(""),
    x: t.float32().default(0),
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    pitch: t.float32().default(0),
  },
  "MissileState",
);
export type MissileState = SchemaType<typeof MissileState>;

export const SkyState = schema(
  {
    tick: t.uint32().default(0), // the simulation step these positions belong to
    pilots: t.map(PilotState), // keyed by session id, bots by bot-N
    missiles: t.map(MissileState),
    round: t.uint16().default(1),
    map: t.uint8().default(0), // index in shared/maps.js
    over: t.boolean().default(false), // results are showing
    left: t.uint16().default(0), // s of the round, or of its results
    boss: t.string().default(""), // one character per part of the airship, its health in % as the code; "" = not here
    broken: t.map("uint8"), // scenery that is not whole: number in map.breakables -> its stage
    targets: t.uint32().default(0), // one bit per map.targets: still there
  },
  "SkyState",
);
export type SkyState = SchemaType<typeof SkyState>;
