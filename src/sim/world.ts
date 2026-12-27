import { shipAt } from "../shared/ships.js";
import { BREAKS, BROKEN, fallAngle, FALL_TIME, SMASH, stageOf } from "../shared/breakables.js";
import { segmentDistance } from "../shared/map.js";
import { zoneOf } from "../shared/damage.js";
import { endingOf } from "../shared/wreck.js";
import { TARGET_KINDS, TARGET_RESPAWN, targetAt } from "../shared/targets.js";
import {
  AA, ARENA, ASSIST, BASE, BTN, CASH, CLOSE, ENDLESS, FILL_PILOTS, FLARE, GROUND, GUN, HEALTH, HOLD, JET_RADIUS, MISSILE, NOVICE, PROTECT, RESPAWN, REWIND_TICKS,
  ROUND,
  SCORE, STEP, STREAKS, TICK_RATE, WING, WATER,
} from "../shared/tuning.js";
import { cleanInput, createFlight, isBoosting, stepFlight } from "../shared/flight.js";
import { angleTo, gunDirection, pickAssist } from "../shared/combat.js";
import { JETS, kitOf, POWERS } from "../shared/jets.js";
import { BOSS, BOSS_PARTS, bossAt, bossHealth, bossId, bossPart, bossPartAt, CORE, hitsBoss, isBossRound } from "../shared/boss.js";
import { baseDistance, crossesGate } from "../shared/map.js";
import { getMap, mapOfRound } from "../shared/maps.js";
import { clamp, forward, lerp, pitchOf, wrapAngle, yawOf } from "../shared/math.js";
import { createBrain, createWingBrain, safeInput, thinkBot, BOT_NAMES, type Brain } from "./bots.js";

// The whole fight, with no networking: SkyRoom.ts feeds it inputs and copies it into the room
// state. Everything that matters (damage, takedowns, score) is decided here.

export interface Vec { x: number; y: number; z: number }
export interface Input { seq: number; aimYaw: number; aimPitch: number; throttle: number; roll: number; buttons: number; view: number }
export type Flight = ReturnType<typeof createFlight>;
export type Kit = ReturnType<typeof kitOf>;
export type Weapon = "guns" | "missile" | "crash" | "aa" | "boss" | "debris";
type BreakKind = keyof typeof BREAKS;
// One entry of map.breakables.
interface Item extends Vec { index: number; kind: string; yaw: number; r: number; mid: number; top: number; place: number; ship: number; arch: number }
// Something that goes off a little later: a blast, or a tall thing coming down on item `item`.
interface Fuse { at: number; by: string; x: number; y: number; z: number; r: number; damage: number; place: number; fall?: { item: number; yaw: number; from: number } }

export interface Pilot {
  id: string;
  name: string;
  account: string; // Bloxity user id once verified, "" = none
  bot: Brain | null;
  leader: string; // a duplicate: whose. Empty for players and bots
  slot: number; // a duplicate: 0 or 1
  maxHp: number;
  jet: string; // id in shared/jets.js
  kit: Kit; // what it can do
  nextKit: { jet: string; kit: Kit } | null; // chosen in the hangar, from the next take-off on
  touch: boolean;
  base: number; // index in map.bases. Also the team: a pilot and their duplicates share it
  s: Flight;
  hp: number;
  zones: number[]; // damage per part of the jet, and the part hit last (shared/damage.js): for show
  zone: number;
  alive: boolean;
  respawnIn: number; // s
  manual: boolean; // comes back only when the player asks to (their death screen)
  asked: boolean; // they did
  lifeScore: number; // score when this life began
  bossDamage: number; // to the airship this round
  flown: number; // s in the air this round
  roundCash: number; // cash when the round began
  revives: number; // used since the last ordinary respawn
  revive: boolean; // a video was watched for one: used at once, or for the next time down
  fell: { x: number; y: number; z: number; yaw: number; streak: number } | null;
  untouched: boolean; // not down once this round, and here from its start
  novice: number; // s in the air people cannot hurt them yet
  holdAsked: boolean; // an ad covers their screen
  holding: number; // s of HOLD left
  protect: number; // s of spawn protection left
  missiles: number;
  reloads: number[]; // s left per missing missile, one entry each
  flareIn: number; // s until flares are ready
  immune: number; // s nobody can lock this pilot after flares
  lockId: string; // pilot being locked
  lockT: number; // s of lock so far
  lockLost: number; // s the target has been out of the cone
  score: number;
  cash: number;
  paidBy: Map<string, number[]>; // person (account, or else pilot id) -> ticks they paid out at (CASH.repeat)
  kills: number;
  deaths: number;
  streak: number;
  deathsInARow: number;
  lastHurtAt: number; // tick
  lastHurtBy: string;
  lastHitId: string; // whom this pilot hit last, and when: their duplicates join in
  lastHitAt: number;
  lastAttackAt: number; // tick lastHurtBy did it (base guns do not count)
  nemesis: string; // who took this pilot down last
  damage: Map<string, { amount: number; at: number }>;
  boosting: boolean;
  firing: boolean;
  // Inputs waiting to be simulated (one per step).
  queue: Input[];
  tokens: number; // steps this client may still take: refills at the tick rate, so a fast clock gains nothing
  starved: number; // ticks in a row without an input
  ack: number; // seq of the last input simulated
  input: Input; // the last one, repeated through short gaps
  buttons: number; // last step's, for edges
  // Position history for the latency rewind, a ring indexed by tick.
  hist: Float64Array;
  histFrom: number; // first tick of this life
  closeIn: number; // s until the next close call can count
  closePending: number; // s left to survive for it
  gates: Map<string, number>; // stunt gate -> tick flown through
  wetAt: number; // tick the sea hurt them last
  smashed: number; // scenery broken since the airship was here last
  combo: number; // ...in a row, each within SMASH.window of the one before
  comboAt: number; // tick of the last
}

export interface Missile {
  id: string; owner: string; target: string;
  x: number; y: number; z: number; yaw: number; pitch: number; life: number;
}

// What the room forwards. `to` = one pilot only.
export interface SimEvent { type: string; to?: string; data: Record<string, unknown> }

const HIST = 16;
const HIST_STRIDE = 3;
const QUEUE_MAX = 45;
const STARVE_TICKS = 8; // ~250 ms without input before the server flies on by itself
const SPAWN_WAIT = 15; // extra ticks at the start of a life
const AUTOPILOT_TICKS = 30; // after this long it flies safely instead of repeating the last input
const idleInput = (): Input => ({ seq: 0, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: 0 });

type TargetKind = keyof typeof TARGET_KINDS;
type Target = { index: number; kind: string; x: number; y: number; z: number; drift: number };

const wall = { t: 0, item: -1, what: "" }; // reused by every ray
const spot = { x: 0, y: 0, z: 0 };

export class SkySim {
  tick = 0;
  // Seconds since the room opened: ships sail by it.
  get time() {
    return this.tick * STEP;
  }
  pilots = new Map<string, Pilot>();
  missiles = new Map<string, Missile>();
  // Balloons, tanks, cargo (map.targets): health left, and the tick a destroyed one is back.
  targets: { health: number; back: number }[] = [];
  // Scenery that can be destroyed (map.breakables): health left and the tick it is whole again.
  // gone: the stage of each, what map.hits and map.ray ask for.
  breaks: { health: number; back: number }[] = [];
  gone = new Uint8Array(0);
  private fuses: Fuse[] = [];
  events: SimEvent[] = [];
  map = getMap(0);
  // What a Bloxity event has changed (events.ts).
  knobs = { moveSpeed: 1, missileReload: 1, bossChance: 1 };
  private nextId = 1;
  // Endless play: the room switches it on. bossLeft: s until the airship comes, or leaves when it is here.
  endless = false;
  bossLeft: number = ENDLESS.bossEvery;
  // Rounds: the room switches them on. `left` s of play, or of results when `over`.
  rounds = false;
  round = 1;
  over = false;
  left: number = ROUND.play;
  // The airship while its round lasts. shots: who hit each part; count: players it was made for.
  boss: { hp: number[]; max: number[]; shots: Set<string>[]; at: { x: number; y: number; z: number; yaw: number }; down: boolean; parts: Pilot[] } | null = null;
  // account -> its paidBy, kept when they leave: coming back does not make old opponents pay in full again.
  private ledgers = new Map<string, Map<string, number[]>>();

  private fill: number;

  constructor(fill = FILL_PILOTS, readonly random: () => number = Math.random, private wings: number = WING.count) {
    this.fill = Math.min(fill, BASE.count); // a bot needs a base too
    this.useMap(0);
  }

  // Everybody has to spawn after this.
  useMap(i: number) {
    this.map = getMap(i);
    this.targets = this.map.targets.map((t: Target) => ({ health: TARGET_KINDS[t.kind as TargetKind].health, back: 0 }));
    this.breaks = this.map.breakables.map((b: Item) => ({ health: BREAKS[b.kind as BreakKind].health, back: 0 }));
    this.gone = new Uint8Array(this.breaks.length);
    this.fuses = [];
  }

  // --- Joining and leaving --------------------------------------------------------
  addPilot(id: string, name: string, opts: { bot?: boolean; touch?: boolean; manual?: boolean; leader?: Pilot; slot?: number } = {}): Pilot {
    const { leader } = opts;
    if (!opts.bot && !leader && this.players.length >= BASE.count) this.dropBots(1); // its base goes to the player
    const p: Pilot = {
      id, name, account: "", base: leader ? leader.base : this.freeBase(), leader: leader?.id ?? "", slot: opts.slot ?? 0, bot: leader ? createWingBrain(this.random) : opts.bot ? createBrain(this.random) : null, touch: !!opts.touch,
      s: createFlight(), hp: 0, zones: [0, 0, 0, 0], zone: 0, maxHp: leader ? WING.health : HEALTH.max, jet: "sparrow", kit: leader ? { ...kitOf("sparrow"), power: "" } : kitOf("sparrow"), nextKit: null, alive: false, respawnIn: 0, protect: 0,
      manual: !!opts.manual, asked: false, lifeScore: 0, bossDamage: 0, flown: 0, roundCash: 0, novice: 0, revives: 0, revive: false, fell: null, untouched: this.left > ROUND.play - 20, holdAsked: false, holding: 0,
      missiles: MISSILE.carried, reloads: [], flareIn: 0, immune: 0,
      lockId: "", lockT: 0, lockLost: 0,
      score: 0, cash: 0, paidBy: new Map(), kills: 0, deaths: 0, streak: 0, deathsInARow: 0,
      lastHurtAt: -1e9, lastHurtBy: "", lastAttackAt: -1e9, lastHitId: "", lastHitAt: -1e9, nemesis: "", damage: new Map(), boosting: false, firing: false,
      queue: [], tokens: 0, starved: 0, ack: -1, input: idleInput(), buttons: 0,
      hist: new Float64Array(HIST * HIST_STRIDE), histFrom: 0,
      closeIn: 0, closePending: 0, gates: new Map(), wetAt: -1e9, smashed: 0, combo: 0, comboAt: -1e9,
    };
    this.pilots.set(id, p);
    this.spawn(p);
    if (leader) return p;
    for (let slot = 0; slot < this.wings; slot++) this.addPilot(`${id}/${slot}`, name, { leader: p, slot });
    if (!opts.bot) this.balanceBots();
    return p;
  }

  removePilot(id: string) {
    const p = this.pilots.get(id);
    if (!p) return;
    for (const o of [...this.pilots.values()]) if (o.leader === id) this.removePilot(o.id);
    this.pilots.delete(id);
    for (const m of this.missiles.values()) if (m.target === id) m.target = "";
    for (const o of this.pilots.values()) {
      if (o.lockId === id) this.dropLock(o);
      if (o.nemesis === id) o.nemesis = "";
      if (o.lastHurtBy === id) o.lastHurtBy = "";
      o.damage.delete(id);
      o.paidBy.delete(id);
      o.paidBy.delete(`${id}/`);
    }
    if (!p.bot) this.balanceBots();
  }

  // Bloxity has confirmed who a player is (account "" = nobody). Their duplicates have the same name.
  identify(id: string, account: string, name: string) {
    const p = this.pilots.get(id);
    if (!p) return;
    for (const o of this.pilots.values()) if (o === p || o.leader === id) o.name = name;
    if (p.account === account) return;
    if (account && !p.account) {
      // Whoever they already paid as a nobody remembers them by the new key.
      for (const o of this.pilots.values()) {
        for (const end of ["", "/"]) {
          const times = o.paidBy.get(id + end);
          if (!times) continue;
          o.paidBy.delete(id + end);
          o.paidBy.set(account + end, [...(o.paidBy.get(account + end) ?? []), ...times]);
        }
      }
    }
    const mine = new Map(p.account ? [] : p.paidBy);
    p.account = account;
    p.paidBy = mine;
    if (!account) return;
    for (const [k, ledger] of this.ledgers) {
      if ([...ledger.values()].every((times) => !times.some((t) => this.recent(t)))) this.ledgers.delete(k);
    }
    for (const [who, times] of this.ledgers.get(account) ?? []) mine.set(who, [...times, ...(mine.get(who) ?? [])]);
    this.ledgers.set(account, mine);
  }

  // Another jet or better parts: at once while parked or down, else after the next landing.
  equip(id: string, jet: string, up: Record<string, number>) {
    const p = this.pilots.get(id);
    if (!p) return;
    p.nextKit = { jet, kit: kitOf(jet, up) };
    if (!p.alive || p.s.ground === GROUND.PARKED) this.refit(p);
  }
  private refit(p: Pilot) {
    if (p.nextKit) {
      p.jet = p.nextKit.jet;
      p.kit = p.nextKit.kit;
      p.nextKit = null;
      p.maxHp = p.kit.hp;
      if (p.alive) this.service(p);
    }
    this.tune(p);
  }
  private tune(p: Pilot) {
    p.s.kSpeed = p.kit.speed;
    p.s.kTurn = p.kit.turn;
    p.s.kTank = p.kit.tank;
    p.s.kMove = this.knobs.moveSpeed;
  }

  private recent(tick: number) {
    return (this.tick - tick) * STEP < CASH.repeatWindow;
  }

  // Everybody but the duplicates.
  get players() {
    return [...this.pilots.values()].filter((p) => !p.leader);
  }

  // On the same side: a pilot and their duplicates.
  allies(a: Pilot, b: Pilot) {
    return a.base === b.base;
  }

  // Who gets the credit for what this pilot does.
  leaderOf(p: Pilot) {
    return p.leader ? this.pilots.get(p.leader) : p;
  }

  // The first base nobody owns. The room never holds more pilots than there are bases.
  private freeBase() {
    const taken = new Set([...this.pilots.values()].map((p) => p.base));
    for (let i = 0; i < BASE.count; i++) if (!taken.has(i)) return i;
    throw new Error("every base is taken");
  }

  get humans() {
    let n = 0;
    for (const p of this.pilots.values()) if (!p.bot) n++;
    return n;
  }

  // Bots fill the room to `fill` pilots and leave one by one as humans join.
  balanceBots() {
    const humans = this.humans;
    const want = humans ? Math.max(0, this.fill - humans) : 0;
    const have = this.players.length - humans;
    this.dropBots(have - want);
    for (let n = have; n < want; n++) {
      const used = new Set([...this.pilots.values()].map((p) => p.name));
      const free = BOT_NAMES.filter((b) => !used.has(b));
      const bot = this.addPilot(`bot-${this.nextId++}`, free[Math.floor(this.random() * free.length)], { bot: true });
      if (this.rounds) this.equip(bot.id, JETS[Math.floor(this.random() * 6)].id, {}); // so newcomers see them all
    }
  }

  // Sends n bots away. The one nobody is fighting goes first.
  private dropBots(n: number) {
    const bots = this.players.filter((p) => p.bot);
    bots.sort((a, b) => Number(a.alive) - Number(b.alive) || a.score - b.score);
    for (const b of bots.slice(0, Math.max(0, n))) this.removePilot(b.id);
  }

  // --- Input --------------------------------------------------------------------------
  // One client message. Malformed, stale and surplus ones are dropped.
  pushInput(id: string, raw: unknown): boolean {
    const p = this.pilots.get(id);
    const input = cleanInput(raw) as Input | null;
    if (!p || !input) return false;
    const last = p.queue.length ? p.queue[p.queue.length - 1].seq : p.ack;
    // A jump forward is fine (messages can be dropped here), a jump of minutes is nonsense.
    if (input.seq <= last || input.seq > last + 60 * 60 * TICK_RATE) return false;
    if (p.queue.length >= QUEUE_MAX) return false;
    p.queue.push(input);
    return true;
  }

  // --- The step ------------------------------------------------------------------------
  step() {
    this.tick++;
    if (this.boss) this.stepBoss();
    if (this.endless && (this.bossLeft -= STEP) <= 0) this.boss ? this.endBoss() : this.callBoss();
    if (this.rounds && (this.left -= STEP) <= 0) this.over ? this.startRound() : this.endRound();
    for (const p of this.pilots.values()) {
      if (p.bot) {
        if (p.alive) this.fly(p, thinkBot(this, p) as Input);
      } else this.consume(p);
      this.recover(p);
    }
    this.targets.forEach((t, i) => {
      if (t.health <= 0 && this.tick >= t.back) t.health = TARGET_KINDS[this.map.targets[i].kind as TargetKind].health;
    });
    this.stepScenery();
    this.stepMissiles();
    if (this.tick % AA.every === 0) this.fireBaseGuns();
    for (const p of this.pilots.values()) {
      if (p.alive) {
        this.updateLock(p);
        this.closeCalls(p);
      }
      this.record(p);
    }
  }

  // --- Rounds ---------------------------------------------------------------------------
  // What points count: double in the Final Rush.
  get worth() {
    return this.rounds && !this.over && this.left <= ROUND.rush ? 2 : 1;
  }

  // --- The airship ------------------------------------------------------------------------
  // It appears while everybody flies: fights end at once, and start again when it is gone.
  private callBoss() {
    this.startBoss();
    this.bossLeft = ENDLESS.bossStay;
    this.ceasefire();
    for (const p of this.pilots.values()) p.bossDamage = 0;
    this.events.push({ type: "boss", data: { state: "come" } });
  }
  private endBoss() {
    const { down } = this.boss;
    this.demolisher();
    for (const p of this.players) if (!p.bot && p.bossDamage > 0) this.events.push({ type: "share", to: p.id, data: { damage: p.bossDamage } });
    this.boss = null;
    this.bossLeft = ENDLESS.bossEvery / this.knobs.bossChance;
    this.ceasefire();
    for (const p of this.pilots.values()) if (p.alive) p.protect = Math.max(p.protect, PROTECT.spawn); // time to look around
    this.events.push({ type: "boss", data: { state: down ? "down" : "away" } });
  }
  private ceasefire() {
    this.missiles.clear();
    for (const p of this.pilots.values()) {
      this.dropLock(p);
      p.damage.clear();
    }
  }
  startBoss() {
    const max = BOSS_PARTS.map((_, i) => bossHealth(i, this.humans));
    const at = bossAt(this.time, { x: 0, y: 0, z: 0, yaw: 0 });
    // To bots, locks and missiles each part looks like a jet that nobody flies.
    const parts = BOSS_PARTS.map((_, i) => ({ id: bossId(i), base: -1, leader: "", bot: createBrain(this.random), protect: 0, immune: 0, alive: true, kit: kitOf(""), s: { ...createFlight(), speed: BOSS.speed } }) as unknown as Pilot);
    this.boss = { hp: [...max], max, shots: max.map(() => new Set()), at, down: false, parts };
    this.stepBoss();
  }
  // Can part i be hurt now?
  bossOpen(i: number) {
    const b = this.boss;
    return !!b && !b.down && !this.over && b.hp[i] > 0 && (i !== CORE || b.hp.every((h, k) => k === CORE || h <= 0));
  }
  // Whoever has this id: a pilot, or a part of the airship.
  quarry(id: string): Pilot | undefined {
    return this.pilots.get(id) ?? this.boss?.parts[bossPart(id)];
  }
  // Everybody somebody could shoot at now.
  private quarries(): Iterable<Pilot> {
    return this.boss ? this.boss.parts : this.pilots.values();
  }
  hitsBoss(x: number, y: number, z: number, r: number) {
    if (this.endless && this.bossLeft > ENDLESS.bossStay - ENDLESS.bossGrace) return false;
    return !!this.boss && !this.boss.down && hitsBoss(this.boss.at, x, y, z, r);
  }

  private stepBoss() {
    const b = this.boss;
    bossAt(this.time, b.at);
    b.parts.forEach((p, i) => {
      bossPartAt(i, b.at, p.s);
      p.s.yaw = b.at.yaw;
      p.alive = this.bossOpen(i);
    });
    BOSS_PARTS.forEach((part, i) => {
      if (part.kind !== "turret" || !this.bossOpen(i) || (this.tick + i * 3) % BOSS.shot) return;
      const from = b.parts[i].s;
      const near: { p: Pilot; d: number }[] = [];
      for (const p of this.pilots.values()) {
        const d = Math.hypot(p.s.x - from.x, p.s.y - from.y, p.s.z - from.z);
        if (p.alive && p.protect <= 0 && d < BOSS.range && !this.safe(p)) near.push({ p, d });
      }
      if (!near.length) return;
      const { p, d } = near[Math.floor(this.random() * near.length)];
      if (this.random() < BOSS.aim * (1 - (0.7 * d) / BOSS.range) && this.map.clear(from, p.s)) this.hurt(p, undefined, BOSS.damage, "boss", from);
    });
  }

  private hitBoss(i: number, shooter: Pilot, amount: number, weapon: Weapon) {
    if (!this.bossOpen(i)) return;
    const b = this.boss;
    const by = this.leaderOf(shooter);
    const dealt = Math.min(amount, b.hp[i]);
    b.hp[i] -= dealt;
    b.shots[i].add(by.id);
    by.bossDamage += dealt;
    by.score += dealt * BOSS.points * this.worth;
    shooter.lastHitId = bossId(i);
    shooter.lastHitAt = this.tick;
    if (!shooter.leader) this.events.push({ type: "hit", to: by.id, data: { id: bossId(i), amount, weapon } });
    if (b.hp[i] > 0) return;
    for (const p of this.pilots.values()) if (p.lockId === bossId(i)) this.dropLock(p);
    const last = i === CORE;
    by.score += (last ? BOSS.finalPoints : BOSS.partPoints) * this.worth;
    if (!last) for (const id of b.shots[i]) this.earnBoss(id, CASH.bossPart, "part");
    this.events.push({ type: "part", data: { i, by: by.id } });
    if (!last) return;
    b.down = true;
    // A share: at least 2% of all the damage there was to do.
    const share = b.max.reduce((n, h) => n + h, 0) * 0.02;
    for (const p of this.players) if (p.bossDamage >= share) this.earnBoss(p.id, CASH.boss, "boss");
    this.earnBoss(by.id, CASH.bossFinal, "final");
    this.left = Math.min(this.left, BOSS.ending);
    this.bossLeft = Math.min(this.bossLeft, BOSS.ending);
  }
  private earnBoss(id: string, amount: number, kind: string) {
    const p = this.pilots.get(id);
    if (p && !p.bot) this.reward(p, amount, kind);
  }

  private endRound() {
    const rows = this.players.sort((a, b) => b.score - a.score || a.deaths - b.deaths);
    this.over = true;
    this.left = ROUND.results;
    this.missiles.clear();
    for (const p of rows) {
      if (p.bot || p.flown < ROUND.minFlown) continue;
      this.reward(p, CASH.round, "round");
      if (p === rows[0] && p.score > 0) this.reward(p, CASH.win, "win");
    }
    this.events.push({ type: "results", data: { boss: this.boss ? (this.boss.down ? "down" : "away") : "", rows: rows.map((p) => ({ id: p.id, name: p.name, bot: !!p.bot, score: p.score, kills: p.kills, deaths: p.deaths })) } });
    for (const p of rows) p.score = Math.round(p.score);
    for (const p of rows) if (!p.bot) this.events.push({ type: "earned", to: p.id, data: { place: rows.indexOf(p) + 1, score: p.score, cash: p.cash - p.roundCash, idle: p.flown < ROUND.minFlown } });
  }

  // Everybody starts on their own runway with a clean sheet.
  private startRound() {
    this.over = false;
    this.round++;
    this.left = ROUND.play;
    this.boss = null;
    this.useMap(mapOfRound(this.round));
    if (isBossRound(this.round, this.knobs.bossChance)) this.startBoss();
    for (const p of this.pilots.values()) {
      p.bossDamage = 0;
      p.score = p.kills = p.deaths = p.streak = p.deathsInARow = p.flown = 0;
      p.roundCash = p.cash;
      p.untouched = true;
      p.revives = 0;
      p.gates.clear();
      p.nemesis = "";
      this.spawn(p);
    }
    this.events.push({ type: "round", data: { no: this.round, boss: !!this.boss } });
  }

  private reward(p: Pilot, amount: number, kind: string) {
    p.cash += amount;
    this.events.push({ type: "cash", to: p.id, data: { amount, kind, repeat: 0 } });
  }

  // A watched video: back in the air close to where it happened, with the streak.
  private lift(p: Pilot) {
    const { fell, revives } = p;
    this.spawn(p);
    p.revive = false;
    p.revives = revives + 1;
    p.streak = fell.streak;
    const x = clamp(fell.x, -ARENA.release * 0.7, ARENA.release * 0.7);
    const z = clamp(fell.z, -ARENA.release * 0.7, ARENA.release * 0.7);
    let y = Math.max(fell.y, 120) + 60;
    while (y < 900 && this.map.hits(x, y, z, 60, this.time, this.gone)) y += 40;
    p.s = createFlight(x, y, z, fell.yaw, 0, GROUND.AIR, p.base);
    this.tune(p);
    p.protect = PROTECT.spawn;
  }

  welcome(id: string) {
    const p = this.pilots.get(id);
    if (p) p.novice = NOVICE;
  }

  // The Respawn button: works once the wait is over.
  askRespawn(id: string) {
    const p = this.pilots.get(id);
    if (p && !p.alive) p.asked = true;
  }

  // "Reset Character" of the portal: home at once. No way out of a lost fight: the attacker still gets it.
  reset(id: string) {
    const p = this.pilots.get(id);
    if (!p || this.over || (p.alive && p.s.ground)) return;
    const by = p.alive && this.recentAttacker(p);
    if (by) this.takeDown(p, by, "crash");
    this.spawn(p);
  }

  // An ad covers this player's screen, or no longer does. recover() decides when they are really held.
  hold(id: string, on: boolean) {
    const p = this.pilots.get(id);
    if (!p) return;
    p.holdAsked = on;
    if (!on && p.holding > 0) this.release(p);
  }
  private release(p: Pilot) {
    p.holding = 0;
    p.holdAsked = false;
    p.protect = Math.max(p.protect, PROTECT.spawn);
  }

  private consume(p: Pilot) {
    if (p.holding > 0) {
      p.queue.length = 0;
      p.starved = AUTOPILOT_TICKS + 1;
    }
    p.tokens = Math.min(p.tokens + 1, 12);
    if (!p.queue.length) {
      p.starved = p.alive ? p.starved + 1 : 0;
      if (p.starved <= STARVE_TICKS || !p.alive) return; // the queue grows by one: it finds its own jitter buffer
      p.ack++; // the server flew this step for them; their late input for it is dropped
      p.tokens = Math.max(0, p.tokens - 1);
      const flown = p.starved > AUTOPILOT_TICKS ? safeInput(this, p) : p.input;
      this.fly(p, { ...flown, seq: p.ack, buttons: 0, roll: 0, view: this.tick } as Input);
      return;
    }
    p.starved = 0;
    // One input per tick, two while a backlog drains.
    const n = Math.min(p.queue.length > 4 ? 2 : 1, p.tokens);
    for (let i = 0; i < n; i++) {
      const input = p.queue.shift();
      p.tokens--;
      p.ack = input.seq;
      p.input = input;
      if (p.alive) this.fly(p, input);
      else p.buttons = input.buttons;
    }
  }

  private fly(p: Pilot, input: Input) {
    const s = p.s;
    s.home = p.base;
    const landing = s.ground === GROUND.LANDING;
    // Nobody shoots out of the safety of their base. The client leaves the button out the same way.
    if (this.safe(p) && input.buttons & BTN.FIRE) input = { ...input, buttons: input.buttons & ~BTN.FIRE };
    const from = { x: s.x, y: s.y, z: s.z };
    const lowWing = Math.sin(s.roll);
    const wasRolling = s.rollT > 0;
    const shot = stepFlight(s, input);
    p.boosting = isBoosting(s, input);
    p.firing = !!(input.buttons & BTN.FIRE) && !s.hot && !s.auto && !s.ground;
    const pressed = input.buttons & ~p.buttons;
    p.buttons = input.buttons;
    if (landing && s.ground === GROUND.PARKED) {
      this.service(p);
      this.refit(p);
    }
    if (p.kit.power === "slip" && s.rollT > 0 && !wasRolling) this.shake(p);
    if (!s.ground && p.starved <= AUTOPILOT_TICKS) {
      p.flown += STEP;
      if (this.endless && !p.bot && Math.floor(p.flown / 60) > Math.floor((p.flown - STEP) / 60)) {
        this.events.push({ type: "minute", to: p.id, data: {} });
        if (Math.floor(p.flown / 60) % ENDLESS.payEvery === 0) this.reward(p, ENDLESS.pay, "flight");
      }
      p.novice = Math.max(0, p.novice - STEP);
    }
    if (s.ground) return; // on the runway: no weapons, and nothing to crash into
    if (s.touch && this.inWater(p, s.touch, lowWing)) return;
    if (shot) {
      p.protect = 0;
      this.fireGuns(p, input);
    }
    if (pressed & BTN.MISSILE) this.fireMissile(p);
    if (pressed & BTN.FLARE) this.fireFlares(p);
    if (!p.alive) return;
    if (this.map.hits(s.x, s.y, s.z, JET_RADIUS, this.time, this.gone) || this.hitsBoss(s.x, s.y, s.z, JET_RADIUS)) {
      const by = this.recentAttacker(p);
      this.takeDown(p, by, "crash");
      this.blast(s, JET_RADIUS + 5, SMASH.crash, by ?? p);
      return;
    }
    this.stuntGates(p, from);
  }

  // The sea hurts, a dive into it is the end. Returns whether it was. lowWing: positive = the left one.
  private inWater(p: Pilot, down: number, lowWing: number) {
    const s = p.s;
    if (this.over) return false;
    if (down < WATER.crash) {
      if (p.protect > 0 || (this.tick - p.wetAt) * STEP < WATER.every) return false;
      p.wetAt = this.tick;
      const amount = Math.round(WATER.hurt + down * WATER.perSpeed);
      // The wing that dipped, or else the tail.
      const side = Math.abs(lowWing) > 0.3 ? Math.sign(lowWing) : 0;
      this.wound(p, amount, { x: s.x + (side ? -Math.cos(s.yaw) * side : Math.sin(s.yaw)) * 20, y: s.y, z: s.z + (side ? Math.sin(s.yaw) * side : Math.cos(s.yaw)) * 20 });
      p.lastHurtAt = this.tick;
      this.events.push({ type: "hurt", to: p.id, data: { by: "", amount, weapon: "water" } });
      if (p.hp > 0) return false;
    }
    this.takeDown(p, this.recentAttacker(p), "crash");
    return true;
  }

  // Who gets the credit when something else finishes this pilot off.
  private recentAttacker(p: Pilot) {
    return (this.tick - p.lastAttackAt) * STEP < SCORE.creditWindow ? this.pilots.get(p.lastHurtBy) : undefined;
  }

  // --- Home bases -----------------------------------------------------------------------
  // At home, and on the way in: out of everybody's reach, guns off.
  safe(p: Pilot) {
    return p.alive && p.base >= 0 && (p.s.ground > 0 || baseDistance(this.map.bases[p.base], p.s) < AA.range);
  }

  // Landed: as good as new.
  private service(p: Pilot) {
    p.hp = p.maxHp;
    p.missiles = p.kit.missiles;
    p.reloads = [];
    p.flareIn = 0;
    p.protect = PROTECT.spawn;
    p.damage.clear();
  }

  // One burst at every stranger in range of an owned base. Flares do not help.
  private fireBaseGuns() {
    if (this.over) return;
    for (const owner of this.players) {
      const base = this.map.bases[owner.base];
      for (const v of this.pilots.values()) {
        if (this.allies(v, owner) || !v.alive || v.protect > 0 || baseDistance(base, v.s) >= AA.range) continue;
        this.wound(v, AA.damage, base);
        v.lastHurtAt = this.tick;
        this.events.push({ type: "hurt", to: v.id, data: { by: "", amount: AA.damage, weapon: "aa" } });
        if (v.hp > 0) continue;
        // Luring somebody in earns the owner nothing; another attacker keeps the takedown.
        for (const id of v.damage.keys()) if (this.pilots.get(id)?.base === owner.base) v.damage.delete(id);
        const by = this.recentAttacker(v);
        this.takeDown(v, by && this.allies(by, owner) ? undefined : by, "aa", owner.id, base);
      }
    }
  }

  // Timers, repair and respawning.
  private recover(p: Pilot) {
    if (!p.alive) {
      p.respawnIn -= STEP;
      if (p.revive && !this.over && p.fell) {
        this.lift(p);
        return;
      }
      if (p.respawnIn <= 0 && !this.over && (!p.manual || p.asked)) this.spawn(p);
      return;
    }
    if (p.holding > 0) {
      p.protect = Math.max(p.protect, 1);
      if ((p.holding -= STEP) <= 0) this.release(p);
    } else if (p.holdAsked && (this.tick - Math.max(p.lastHurtAt, p.lastHitAt)) * STEP >= HOLD.quiet) p.holding = HOLD.max;
    if (!this.safe(p)) p.protect = Math.max(0, p.protect - STEP);
    p.flareIn = Math.max(0, p.flareIn - STEP);
    p.immune = Math.max(0, p.immune - STEP);
    p.closeIn = Math.max(0, p.closeIn - STEP);
    if ((this.tick - p.lastHurtAt) * STEP >= HEALTH.regenDelay - (p.kit.power === "repair" ? POWERS.repair : 0)) p.hp = Math.min(p.maxHp, p.hp + HEALTH.regen * STEP);
    if (p.kit.power === "mend" && !p.s.ground) {
      for (const o of this.pilots.values()) {
        if (o === p || !o.alive || !this.allies(o, p) || o.hp >= o.maxHp || Math.hypot(o.s.x - p.s.x, o.s.y - p.s.y, o.s.z - p.s.z) > POWERS.mend.range) continue;
        o.hp = Math.min(o.maxHp, o.hp + POWERS.mend.hp * STEP);
      }
    }
    for (let i = p.reloads.length - 1; i >= 0; i--) {
      p.reloads[i] -= STEP;
      if (p.reloads[i] <= 0) {
        p.reloads.splice(i, 1);
        p.missiles++;
      }
    }
  }

  // --- Spawning -----------------------------------------------------------------------
  // Parked on the pilot's own runway, a duplicate on its pad. Nobody can hurt or lock them until some time after take-off.
  spawn(p: Pilot) {
    const base = this.map.bases[p.base];
    const at = p.leader ? base.pads[p.slot] : base.park;
    p.s = createFlight(at.x, at.y, at.z, at.yaw, 0, GROUND.PARKED, p.base);
    p.alive = false;
    this.refit(p);
    p.hp = p.maxHp;
    p.alive = true;
    p.asked = false;
    p.lifeScore = p.score;
    p.revives = 0;
    p.protect = p.deathsInARow >= 2 ? PROTECT.comeback : PROTECT.spawn;
    p.missiles = p.leader ? 0 : p.kit.missiles;
    p.reloads = [];
    p.flareIn = 0;
    p.immune = 0;
    p.damage.clear();
    p.lastHurtAt = -1e9;
    p.lastHurtBy = "";
    p.lastAttackAt = -1e9;
    p.histFrom = this.tick;
    p.starved = -SPAWN_WAIT; // the first input of a new life is a round trip away
    p.closePending = 0;
    this.dropLock(p);
    this.events.push({ type: "spawn", to: p.id, data: { yaw: at.yaw } });
  }

  // --- History ---------------------------------------------------------------------------
  private record(p: Pilot) {
    const i = (this.tick % HIST) * HIST_STRIDE;
    p.hist[i] = p.s.x;
    p.hist[i + 1] = p.s.y;
    p.hist[i + 2] = p.s.z;
  }

  // Where a pilot was at a (fractional) tick, never before this life or outside the history.
  positionAt(p: Pilot, tick: number): Vec {
    const newest = this.tick - 1; // this tick is being simulated: not recorded yet
    const t = clamp(tick, Math.max(p.histFrom + 1, newest - HIST + 2), newest);
    if (newest <= p.histFrom + 1) return { x: p.s.x, y: p.s.y, z: p.s.z };
    const a = Math.floor(t);
    const b = Math.min(a + 1, newest);
    const i = (a % HIST) * HIST_STRIDE;
    const j = (b % HIST) * HIST_STRIDE;
    const f = t - a;
    return { x: lerp(p.hist[i], p.hist[j], f), y: lerp(p.hist[i + 1], p.hist[j + 1], f), z: lerp(p.hist[i + 2], p.hist[j + 2], f) };
  }

  // --- Guns --------------------------------------------------------------------------------
  private gauss() {
    return Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(this.random() * Math.PI * 2);
  }

  private fireGuns(p: Pilot, input: Input) {
    const s = p.s;
    const dir = gunDirection(s, input.aimYaw, input.aimPitch, { x: 0, y: 0, z: 0 });
    // What the shooter had on screen, within the rewind cap.
    const view = p.bot ? this.tick : clamp(input.view, this.tick - REWIND_TICKS, this.tick);
    const targets: (Vec & { p: Pilot })[] = [];
    for (const o of this.pilots.values()) {
      if (this.boss || this.allies(o, p) || !o.alive || o.protect > 0 || this.safe(o)) continue;
      targets.push({ ...this.positionAt(o, view), p: o });
    }
    const cone = p.bot ? ASSIST.desktop : p.touch ? ASSIST.touch : ASSIST.desktop;
    // People can also shoot at the scenery. Jets always come first for the aim assist.
    const things = p.bot ? [] : (this.map.targets as Target[]).filter((t) => this.targets[t.index].health > 0).map((t) => ({ ...targetAt(t, this.time, { x: 0, y: 0, z: 0 }), t }));
    const parts = (this.boss?.parts ?? []).flatMap((o, i) => (o.alive ? [{ x: o.s.x, y: o.s.y, z: o.s.z, i }] : []));
    const aimed = pickAssist(s, dir, parts, cone, GUN.range) ?? pickAssist(s, dir, targets, cone, GUN.range) ?? pickAssist(s, dir, things, cone, GUN.range);
    if (aimed) {
      const len = Math.hypot(aimed.x - s.x, aimed.y - s.y, aimed.z - s.z);
      dir.x = (aimed.x - s.x) / len;
      dir.y = (aimed.y - s.y) / len;
      dir.z = (aimed.z - s.z) / len;
    }
    const spread = GUN.spread * (p.bot ? p.bot.spread : 1);
    const yaw = yawOf(dir.x, dir.z) + this.gauss() * spread;
    const pitch = pitchOf(dir.x, dir.y, dir.z) + this.gauss() * spread;
    forward(yaw, pitch, dir);
    // The nearest jet the bullet passes through.
    let hit: Pilot = null;
    let hitAt: Vec = null;
    let nearest: number = GUN.range;
    for (const t of targets) {
      const x = t.x - s.x, y = t.y - s.y, z = t.z - s.z;
      const along = x * dir.x + y * dir.y + z * dir.z;
      if (along <= 0 || along > nearest) continue;
      if (Math.hypot(x - dir.x * along, y - dir.y * along, z - dir.z * along) > GUN.hitRadius) continue;
      nearest = along;
      hit = t.p;
      hitAt = t;
    }
    let thing: number = -1;
    for (const o of things) {
      const x = o.x - s.x, y = o.y - s.y, z = o.z - s.z;
      const along = x * dir.x + y * dir.y + z * dir.z;
      if (along <= 0 || along > nearest) continue;
      if (Math.hypot(x - dir.x * along, y - dir.y * along, z - dir.z * along) > TARGET_KINDS[o.t.kind as TargetKind].radius) continue;
      nearest = along;
      thing = o.t.index;
      hitAt = o;
    }
    let part = -1;
    for (const o of parts) {
      const x = o.x - s.x, y = o.y - s.y, z = o.z - s.z;
      const along = x * dir.x + y * dir.y + z * dir.z;
      if (along <= 0 || along > nearest || Math.hypot(x - dir.x * along, y - dir.y * along, z - dir.z * along) > BOSS_PARTS[o.i].r) continue;
      nearest = along;
      part = o.i;
      hitAt = o;
    }
    // Walls stop bullets, and break.
    this.map.ray(s, dir, nearest, this.time, this.gone, wall, false);
    if (wall.what && (part < 0 && thing < 0 && !hit || wall.t < nearest - 7)) {
      const at = { x: s.x + dir.x * wall.t, y: s.y + dir.y * wall.t, z: s.z + dir.z * wall.t };
      if (wall.item >= 0 && !p.bot && this.map.clear(s, at)) this.hitItem(wall.item, GUN.damage * p.kit.gun, p, yawOf(dir.x, dir.z), true);
      return;
    }
    if (part >= 0) {
      if (this.map.clear(s, hitAt)) this.hitBoss(part, p, GUN.damage * p.kit.gun, "guns");
    } else if (thing >= 0) {
      if (this.map.clear(s, hitAt)) this.hitTarget(thing, p);
    } else if (hit && this.map.clear(s, hitAt)) this.hurt(hit, p, GUN.damage * p.kit.gun, "guns");
  }

  // quiet: a blast did it, not a shot of theirs.
  private hitTarget(i: number, by: Pilot | undefined, amount: number = GUN.damage, quiet = false) {
    if (this.over) return;
    const t = this.targets[i];
    if (t.health <= 0) return;
    t.health -= amount;
    if (by && !quiet) this.events.push({ type: "hit", to: by.id, data: { id: "", amount, weapon: "guns", target: i } });
    if (t.health > 0) return;
    t.back = this.tick + Math.round(TARGET_RESPAWN / STEP);
    const where = this.map.targets[i];
    this.events.push({ type: "pop", data: { i, by: by?.id ?? "" } });
    // Fuel burns: whatever stands next to a tank goes with it.
    if (where.kind === "tank") this.light(where, { r: 30, damage: 90, wait: 0.3 }, by, this.placeOf(where));
    if (!by || by.bot) return;
    const kind = TARGET_KINDS[where.kind as TargetKind];
    by.score += kind.points * this.worth;
    by.cash += kind.cash;
    this.events.push({ type: "cash", to: by.id, data: { amount: kind.cash, kind: this.map.targets[i].kind, repeat: 0 } });
  }

  // --- Scenery (shared/breakables.js) ------------------------------------------------------------------
  // The place a point belongs to, or -1: things of one place set each other off from further away.
  private placeOf(at: Vec) {
    return this.map.places.findIndex((p: Vec) => Math.hypot(p.x - at.x, p.z - at.z) < 70);
  }
  private itemAt(i: number): Vec {
    const it = this.map.breakables[i];
    const at = it.ship >= 0 ? shipAt(this.map.ships[it.ship], this.time, { x: 0, z: 0, yaw: 0 }) : it;
    return { x: at.x, y: it.y + it.mid, z: at.z };
  }
  // yaw: which way it was pushed. shot: by a bullet of `by`, who hears about it.
  hitItem(i: number, amount: number, by: Pilot | undefined, yaw: number, shot = false) {
    if (this.over || this.gone[i] === BROKEN) return;
    const it = this.map.breakables[i], kind = BREAKS[it.kind as BreakKind] as { health: number; cash: number; points: number; back: number; big?: boolean; fall?: number; blast?: { r: number; damage: number; wait: number } };
    const b = this.breaks[i];
    b.health -= amount;
    this.gone[i] = stageOf(b.health / kind.health);
    if (by && shot) this.events.push({ type: "hit", to: by.id, data: { id: "", amount, weapon: "guns", item: i } });
    if (b.health > 0) return;
    b.back = this.tick + Math.round(kind.back / STEP);
    by = by && this.leaderOf(by);
    this.events.push({ type: "break", data: { i, by: by?.id ?? "", yaw: Math.round(yaw * 100) / 100 } });
    const at = this.itemAt(i);
    if (kind.fall) this.fuses.push({ at: this.tick, by: by?.id ?? "", ...at, r: 0, damage: 0, place: -1, fall: { item: i, yaw, from: this.tick } });
    if (kind.blast) {
      // What falls goes off where it lands.
      const reach = kind.fall ? kind.fall * 0.5 : 0;
      this.light({ x: at.x - Math.sin(yaw) * reach, y: kind.fall ? it.y + 4 : at.y, z: at.z - Math.cos(yaw) * reach }, kind.blast, by, it.place);
    }
    if (by && !by.bot) this.credit(by, kind, i);
  }
  // Points go up in a row, Cash goes down with every one of the last minutes: a treat, never a living.
  private credit(by: Pilot, kind: { cash: number; points: number; big?: boolean }, i: number) {
    by.combo = (this.tick - by.comboAt) * STEP < SMASH.window ? by.combo + 1 : 1;
    by.comboAt = this.tick;
    by.smashed += kind.points;
    const points = kind.points * Math.min(by.combo, SMASH.most) * this.worth;
    by.score += points;
    const times = (by.paidBy.get("!smash") ?? []).filter((t) => this.recent(t));
    const amount = Math.max(1, Math.round(kind.cash * Math.max(SMASH.least, SMASH.fade ** times.length)));
    by.paidBy.set("!smash", [...times, this.tick]);
    by.cash += amount;
    this.events.push({ type: "cash", to: by.id, data: { amount, kind: "smash", repeat: 0 } });
    this.events.push({ type: "smash", to: by.id, data: { n: by.combo, points, i, big: !!kind.big } });
  }
  private light(at: Vec, blast: { r: number; damage: number; wait: number }, by: Pilot | undefined, place: number) {
    this.fuses.push({ at: this.tick + Math.round(blast.wait / STEP), by: by?.id ?? "", x: at.x, y: at.y, z: at.z, r: blast.r, damage: blast.damage, place });
  }
  // Hurts scenery and targets around a point, never jets.
  blast(at: Vec, r: number, amount: number, by: Pilot | undefined, place = -1) {
    this.map.breakables.forEach((it: Item, i: number) => {
      if (this.gone[i] === BROKEN) return;
      const o = this.itemAt(i);
      // Within one harbour everything hangs together.
      const reach = r * (place >= 0 && it.place === place ? 1.35 : 1) + Math.min(it.r * 0.6, 26);
      if (Math.abs(o.x - at.x) > reach || Math.abs(o.z - at.z) > reach || Math.hypot(o.x - at.x, o.y - at.y, o.z - at.z) > reach) return;
      this.hitItem(i, amount, by, yawOf(o.x - at.x || 0.01, o.z - at.z));
    });
    this.targets.forEach((t, i) => {
      if (t.health <= 0) return;
      const o = targetAt(this.map.targets[i], this.time, { x: 0, y: 0, z: 0 });
      const same = place >= 0 && this.placeOf(o) === place;
      if (Math.hypot(o.x - at.x, o.y - at.y, o.z - at.z) < r * (same ? 1.35 : 1) + 4) this.hitTarget(i, by, amount, true);
    });
  }
  private stepScenery() {
    const now = this.fuses;
    this.fuses = [];
    for (const f of now) {
      const by = this.pilots.get(f.by);
      if (f.fall) {
        this.crush(f.fall, by);
        if ((this.tick - f.fall.from) * STEP < FALL_TIME) this.fuses.push(f);
      } else if (this.tick < f.at) this.fuses.push(f);
      else this.blast(f, f.r, f.damage, by, f.place);
    }
    if (this.tick % 15) return;
    this.breaks.forEach((b, i) => {
      if (this.gone[i] !== BROKEN || this.tick < b.back) return;
      // Never around somebody.
      const at = this.itemAt(i), room = this.map.breakables[i].r + 45;
      for (const p of this.pilots.values()) if (p.alive && Math.hypot(p.s.x - at.x, p.s.y - at.y, p.s.z - at.z) < room) return;
      b.health = BREAKS[this.map.breakables[i].kind as BreakKind].health;
      this.gone[i] = 0;
    });
  }
  // Something tall tips over: jets it lands on are down, and whoever felled it gets them.
  private crush(fall: { item: number; yaw: number; from: number }, by: Pilot | undefined) {
    if (this.boss || this.over) return;
    const it = this.map.breakables[fall.item], a = fallAngle((this.tick - fall.from) * STEP), long = it.top;
    const beam = { ax: it.x, ay: it.y, az: it.z, bx: it.x - Math.sin(fall.yaw) * Math.sin(a) * long, by: it.y + Math.cos(a) * long, bz: it.z - Math.cos(fall.yaw) * Math.sin(a) * long };
    for (const p of [...this.pilots.values()]) {
      if (!p.alive || p.s.ground || p.protect > 0 || this.safe(p) || this.leaderOf(p)?.novice > 0) continue;
      if (segmentDistance(p.s.x, p.s.y, p.s.z, beam) < JET_RADIUS + 3) this.takeDown(p, by && !this.allies(by, p) ? by : undefined, "debris", "", { x: it.x, y: it.y + long, z: it.z });
    }
  }
  // The airship has been here: who broke the most since last time?
  private demolisher() {
    const best = this.players.filter((p) => !p.bot && p.smashed > 0).sort((a, b) => b.smashed - a.smashed)[0];
    for (const p of this.pilots.values()) p.smashed = 0;
    if (!best) return;
    best.cash += SMASH.prize;
    this.events.push({ type: "cash", to: best.id, data: { amount: SMASH.prize, kind: "demolisher", repeat: 0 } });
    this.events.push({ type: "demolisher", data: { id: best.id } });
  }

  // How many times the usual a lock on the present target takes.
  private lockSlow(p: Pilot) {
    return (p.kit.power === "eye" ? POWERS.eye : 1) * (this.quarry(p.lockId)?.kit.power === "veil" ? POWERS.veil : 1);
  }

  // Everything that follows this jet loses it.
  private shake(p: Pilot) {
    for (const m of this.missiles.values()) if (m.target === p.id) m.target = "";
    for (const o of this.pilots.values()) if (o.lockId === p.id) this.dropLock(o);
  }

  // --- Missiles and flares ---------------------------------------------------------------------
  private dropLock(p: Pilot) {
    p.lockId = "";
    p.lockT = 0;
    p.lockLost = 0;
  }

  canLock(p: Pilot, o: Pilot, dir: Vec): boolean {
    if (!o || (this.boss && o.base >= 0) || this.allies(o, p) || !o.alive || o.protect > 0 || o.immune > 0 || this.safe(o)) return false;
    if (Math.hypot(o.s.x - p.s.x, o.s.y - p.s.y, o.s.z - p.s.z) > MISSILE.lockRange) return false;
    if (angleTo(p.s, dir, o.s) > MISSILE.lockCone) return false;
    return this.map.clear(p.s, o.s) && !this.map.cloudBetween(p.s, o.s);
  }

  private updateLock(p: Pilot) {
    if (p.missiles < 1 || p.s.auto || this.safe(p)) return this.dropLock(p);
    const dir = gunDirection(p.s, p.input.aimYaw, p.input.aimPitch, { x: 0, y: 0, z: 0 });
    if (p.lockId) {
      const o = this.quarry(p.lockId);
      if (this.canLock(p, o, dir)) {
        p.lockT = Math.min(MISSILE.lockTime, p.lockT + STEP / this.lockSlow(p));
        p.lockLost = 0;
        return;
      }
      p.lockLost += STEP;
      if (o && o.alive && o.immune <= 0 && p.lockLost < MISSILE.lockGrace) return;
      this.dropLock(p);
    }
    let best = Infinity;
    for (const o of this.quarries()) {
      if (!o.alive || o === p) continue;
      const a = angleTo(p.s, dir, o.s);
      if (a < best && a <= MISSILE.lockCone && this.canLock(p, o, dir)) {
        best = a;
        p.lockId = o.id;
      }
    }
  }

  private fireMissile(p: Pilot) {
    if (p.missiles < 1 || p.lockT < MISSILE.lockTime - 1e-6 || p.s.auto || this.safe(p)) return;
    p.missiles--;
    p.reloads.push(MISSILE.reload * p.kit.reload * this.knobs.missileReload);
    p.protect = 0;
    const s = p.s;
    const d = forward(s.yaw, s.pitch, { x: 0, y: 0, z: 0 });
    const m: Missile = {
      id: `m${this.nextId++}`, owner: p.id, target: p.lockId,
      x: s.x + d.x * 12, y: s.y + d.y * 12 - 2, z: s.z + d.z * 12, yaw: s.yaw, pitch: s.pitch, life: MISSILE.life,
    };
    this.missiles.set(m.id, m);
    this.dropLock(p);
  }

  private fireFlares(p: Pilot) {
    if (p.flareIn > 0) return;
    p.flareIn = FLARE.cooldown;
    p.immune = FLARE.immune;
    for (const o of this.pilots.values()) if (o.lockId === p.id) this.dropLock(o);
    for (const m of this.missiles.values()) if (m.target === p.id) m.target = "";
    this.events.push({ type: "flare", data: { id: p.id } });
  }

  private stepMissiles() {
    const d = { x: 0, y: 0, z: 0 };
    for (const m of this.missiles.values()) {
      const target = m.target ? this.quarry(m.target) : undefined;
      if (target && target.alive && !this.map.inCloud(target.s) && !this.safe(target)) {
        const t = target.s;
        const dist = Math.hypot(t.x - m.x, t.y - m.y, t.z - m.z);
        // Aim a little ahead of a crossing jet.
        const lead = Math.min(dist / MISSILE.speed, 0.6) * 0.6;
        forward(t.yaw, t.pitch, d);
        const x = t.x + d.x * t.speed * lead - m.x;
        const y = t.y + d.y * t.speed * lead - m.y;
        const z = t.z + d.z * t.speed * lead - m.z;
        const cosP = Math.max(0.17, Math.cos(m.pitch));
        const ey = wrapAngle(yawOf(x, z) - m.yaw) * cosP;
        const ep = pitchOf(x, y, z) - m.pitch;
        const off = Math.hypot(ey, ep);
        const k = off > MISSILE.turn * STEP ? (MISSILE.turn * STEP) / off : 1;
        m.yaw = wrapAngle(m.yaw + (ey * k) / cosP);
        m.pitch = clamp(m.pitch + ep * k, -1.5, 1.5);
      } else m.target = "";
      forward(m.yaw, m.pitch, d);
      const from = { x: m.x, y: m.y, z: m.z };
      m.x += d.x * MISSILE.speed * STEP;
      m.y += d.y * MISSILE.speed * STEP;
      m.z += d.z * MISSILE.speed * STEP;
      m.life -= STEP;

      // Houses and balloons are not solid, but they stop a missile.
      this.map.ray(from, d, MISSILE.speed * STEP, this.time, this.gone, wall, false);
      let boom = m.life <= 0 || m.y < 0 || !!wall.what || this.map.hits(m.x, m.y, m.z, 1, this.time, this.gone) || this.targets.some((t, i) => {
        if (t.health <= 0) return false;
        const o = targetAt(this.map.targets[i], this.time, spot);
        return Math.abs(o.x - m.x) < 20 && Math.abs(o.z - m.z) < 20 && Math.hypot(o.x - m.x, o.y - m.y, o.z - m.z) < TARGET_KINDS[this.map.targets[i].kind as TargetKind].radius;
      });
      // Only what was locked: a stray missile never surprises a bystander.
      for (const o of [this.quarry(m.target)]) {
        if (!o?.alive) continue;
        // Closest point of this step's path to the jet (a missile covers ~10 m per step).
        const L = MISSILE.speed * STEP;
        const along = clamp((o.s.x - from.x) * d.x + (o.s.y - from.y) * d.y + (o.s.z - from.z) * d.z, 0, L);
        const miss = Math.hypot(o.s.x - from.x - d.x * along, o.s.y - from.y - d.y * along, o.s.z - from.z - d.z * along);
        const part = bossPart(o.id);
        if (miss > (part >= 0 ? BOSS_PARTS[part].r : MISSILE.fuse)) continue;
        boom = true;
        const owner = this.pilots.get(m.owner);
        if (part >= 0) {
          if (owner) this.hitBoss(part, owner, MISSILE.damage, "missile");
          break;
        }
        this.hurt(o, owner, MISSILE.damage * (o.kit.power === "plate" ? POWERS.plate : 1), "missile", from);
        break;
      }
      if (boom) {
        this.missiles.delete(m.id);
        this.blast(m, SMASH.reach, SMASH.missile, this.pilots.get(m.owner));
        this.events.push({ type: "boom", data: { x: m.x, y: m.y, z: m.z } });
      }
    }
  }

  // --- Damage and takedowns ------------------------------------------------------------------------
  // from: where it came from, when that is not where the attacker is.
  hurt(v: Pilot, by: Pilot | undefined, amount: number, weapon: Weapon, from: Vec | undefined = by?.s) {
    if (this.over || (this.boss && by) || !v.alive || v.protect > 0 || this.safe(v) || (by && this.allies(by, v))) return;
    const person = by && this.leaderOf(by);
    if (person && !person.bot) {
      if (this.leaderOf(v)?.novice > 0) return;
      if (!this.leaderOf(v)?.bot) person.novice = 0;
    }
    this.wound(v, amount, from);
    v.lastHurtAt = this.tick;
    if (by) {
      v.lastHurtBy = by.id;
      v.lastAttackAt = this.tick;
      by.lastHitId = v.id;
      by.lastHitAt = this.tick;
      const d = v.damage.get(by.id);
      const fresh = d && (this.tick - d.at) * STEP < SCORE.assistWindow;
      v.damage.set(by.id, { amount: (fresh ? d.amount : 0) + amount, at: this.tick });
      this.events.push({ type: "hit", to: by.id, data: { id: v.id, amount, weapon } });
    }
    this.events.push({ type: "hurt", to: v.id, data: { by: by?.id ?? "", amount, weapon } });
    if (v.hp <= 0) this.takeDown(v, by, weapon, "", from);
  }

  // Takes health, and notes which part of the jet it cost. The luck is not this.random: only for show.
  private wound(v: Pilot, amount: number, from?: Vec) {
    v.zone = zoneOf(v.s, from ?? null, ((this.tick * 0.6180339887 + v.hp * 0.137) % 1 + 1) % 1);
    v.zones[v.zone] += Math.min(amount, Math.max(0, v.hp));
    v.hp -= amount;
  }

  // Money for bringing v down, or for helping.
  private pay(to: Pilot, v: Pilot, kind: "takedown" | "assist", byWing = false) {
    const owner = this.leaderOf(v);
    let amount: number = kind === "assist" ? CASH.assist : v.leader ? CASH.wingTakedown : v.bot ? CASH.botTakedown : CASH.takedown;
    if (byWing) amount *= CASH.wingShare;
    let repeat = 0;
    if (owner && !owner.bot) {
      // A person's two duplicates count together, apart from the person.
      const person = owner.account || owner.id;
      const key = v.leader ? `${person}/` : person;
      const times = (to.paidBy.get(key) ?? []).filter((t) => this.recent(t));
      // The same account in two tabs pays itself nothing.
      repeat = to.account && to.account === owner.account ? CASH.repeat.length : times.length;
      amount *= CASH.repeat[repeat] ?? 0;
      if (amount > 0) times.push(this.tick); // unpaid ones do not keep the wait going
      to.paidBy.set(key, times);
    }
    amount = Math.round(amount);
    to.cash += amount;
    if (!to.bot) this.events.push({ type: "cash", to: to.id, data: { amount, kind, repeat } });
  }

  // baseOf: whose base guns did it.
  takeDown(v: Pilot, by: Pilot | undefined, weapon: Weapon, baseOf = "", from: Vec | undefined = by?.s) {
    if (!v.alive) return;
    const seed = (this.tick * 31 + v.deaths * 7 + v.base) >>> 0; // not this.random: only for show
    const { end, side } = endingOf(weapon, v.s, from ?? null, seed);
    if (by === v || this.over) by = undefined;
    // A duplicate's takedown pays its owner a share, or all of it when the owner had a real hand in it.
    let byWing = false;
    if (by?.leader) {
      by = this.leaderOf(by);
      const own = by && v.damage.get(by.id);
      byWing = !own || own.amount < SCORE.assistDamage || (this.tick - own.at) * STEP > SCORE.assistWindow;
    }
    const wing = !!v.leader;
    v.fell = { x: v.s.x, y: v.s.y, z: v.s.z, yaw: v.s.yaw, streak: v.streak };
    v.untouched = false;
    v.alive = false;
    v.hp = 0;
    v.deaths++;
    v.deathsInARow++;
    v.respawnIn = wing ? WING.respawn : RESPAWN.delay;
    v.boosting = v.firing = false;
    this.dropLock(v);
    const lostStreak = v.streak;
    v.streak = 0;
    let points = 0;
    let payback = false;
    let bounty = false;
    let streak = 0;
    if (by && wing) {
      points = SCORE.wingTakedown * (byWing ? SCORE.wingShare : 1) * this.worth;
      by.score += points;
    } else if (by && byWing) {
      points = (v.bot ? SCORE.botTakedown : SCORE.takedown) * SCORE.wingShare * this.worth;
      by.score += points;
      by.kills++;
      v.nemesis = by.id;
    } else if (by) {
      payback = by.nemesis === v.id;
      bounty = lostStreak >= SCORE.bountyStreak;
      points = v.bot ? SCORE.botTakedown : SCORE.takedown;
      if (payback) {
        points += SCORE.payback;
        by.nemesis = "";
      }
      if (bounty) points += SCORE.bounty;
      points *= this.worth;
      by.score += points;
      by.kills++;
      by.streak++;
      by.deathsInARow = 0;
      if (STREAKS.includes(by.streak)) streak = by.streak;
      v.nemesis = by.id;
    }
    if (by) this.pay(by, v, "takedown", byWing);
    if (by && !byWing) {
      if (by.kit.power === "rush") {
        by.s.boost = 1;
        by.s.boostLock = 0;
      } else if (by.kit.power === "cool") {
        by.s.heat = by.s.hot = 0;
        if (by.reloads.length) by.reloads.sort((a, b) => a - b)[0] = 0;
      }
    }
    const assists: string[] = [];
    for (const [id, d] of v.damage) {
      const o = this.pilots.get(id);
      if (wing || this.over || !o || o.leader || o === by || d.amount < SCORE.assistDamage || (this.tick - d.at) * STEP > SCORE.assistWindow) continue;
      o.score += SCORE.assist * this.worth;
      this.pay(o, v, "assist");
      assists.push(id);
    }
    v.damage.clear();
    this.events.push({
      type: "down",
      data: {
        id: v.id, by: by?.id ?? "", byWing, weapon, baseOf, points, payback, bounty, streak, assists,
        x: v.s.x, y: v.s.y, z: v.s.z, yaw: v.s.yaw, pitch: v.s.pitch, roll: v.s.roll, speed: v.s.speed, end, side, seed,
      },
    });
  }

  // --- Bonuses ----------------------------------------------------------------------------------------
  private bonus(p: Pilot, kind: string, points: number, name = "") {
    if (this.over) return;
    points *= this.worth;
    p.score += points;
    this.events.push({ type: "bonus", to: p.id, data: { kind, points, name } });
  }

  private closeCalls(p: Pilot) {
    if (p.bot) return;
    if (p.closePending > 0) {
      p.closePending -= STEP;
      if (p.closePending <= 0) this.bonus(p, "close", SCORE.closeCall);
      return;
    }
    if (p.closeIn > 0 || p.protect > 0 || p.s.speed < CLOSE.minSpeed) return;
    const s = p.s;
    const land = this.map.heightAt(s.x, s.z);
    let near = (land > 6 && s.y - land < CLOSE.ground) || this.map.hits(s.x, s.y, s.z, CLOSE.ground, this.time, this.gone);
    if (!near) {
      for (const o of this.pilots.values()) {
        if (this.allies(o, p) || !o.alive || Math.abs(o.s.x - s.x) > CLOSE.jet) continue;
        // Head-on or crossing: formation flying is not a close call.
        if (Math.hypot(o.s.x - s.x, o.s.y - s.y, o.s.z - s.z) < CLOSE.jet && Math.cos(o.s.yaw - s.yaw) < 0.5) near = true;
      }
    }
    if (near) {
      p.closePending = CLOSE.survive; // it only counts if you live through it
      p.closeIn = CLOSE.cooldown;
    }
  }

  private stuntGates(p: Pilot, from: Vec) {
    if (p.bot) return;
    for (const route of this.map.routes) {
      let done = 0;
      let crossed = false;
      for (let i = 0; i < route.gates.length; i++) {
        const key = `${route.id}/${i}`;
        if (Math.abs(route.gates[i].x - p.s.x) < 260 && crossesGate(route.gates[i], from, p.s)) {
          p.gates.set(key, this.tick);
          crossed = true;
        }
        const at = p.gates.get(key);
        if (at !== undefined && (this.tick - at) * STEP < 12) done++;
      }
      if (!crossed || done < route.gates.length) continue;
      for (let i = 0; i < route.gates.length; i++) p.gates.delete(`${route.id}/${i}`);
      // Once every 20 s per route, or circling an arch would beat dogfighting.
      const last = p.gates.get(route.id);
      if (last !== undefined && (this.tick - last) * STEP < 20) continue;
      p.gates.set(route.id, this.tick);
      this.bonus(p, "stunt", SCORE.stunt, route.name);
    }
  }
}
