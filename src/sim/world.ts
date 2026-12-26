import {
  ASSIST, BTN, CLOSE, FILL_PILOTS, FLARE, GUN, HEALTH, JET_RADIUS, MISSILE, PROTECT, RESPAWN, REWIND_TICKS,
  SCORE, STEP, STREAKS, TICK_RATE,
} from "../shared/tuning.js";
import { cleanInput, createFlight, isBoosting, stepFlight } from "../shared/flight.js";
import { angleTo, gunDirection, pickAssist } from "../shared/combat.js";
import { CORAL_ISLES, crossesGate } from "../shared/map.js";
import { clamp, forward, lerp, pitchOf, wrapAngle, yawOf } from "../shared/math.js";
import { createBrain, safeInput, thinkBot, BOT_NAMES, type Brain } from "./bots.js";

// The whole fight, with no networking: SkyRoom.ts feeds it inputs and copies it into the room
// state. Everything that matters (damage, takedowns, score) is decided here.

export interface Vec { x: number; y: number; z: number }
export interface Input { seq: number; aimYaw: number; aimPitch: number; throttle: number; roll: number; buttons: number; view: number }
export type Flight = ReturnType<typeof createFlight>;
export type Weapon = "guns" | "missile" | "crash";

export interface Pilot {
  id: string;
  name: string;
  bot: Brain | null;
  touch: boolean;
  s: Flight;
  hp: number;
  alive: boolean;
  respawnIn: number; // s
  protect: number; // s of spawn protection left
  missiles: number;
  reloads: number[]; // s left per missing missile, one entry each
  flareIn: number; // s until flares are ready
  immune: number; // s nobody can lock this pilot after flares
  lockId: string; // pilot being locked
  lockT: number; // s of lock so far
  lockLost: number; // s the target has been out of the cone
  score: number;
  kills: number;
  deaths: number;
  streak: number;
  deathsInARow: number;
  lastHurtAt: number; // tick
  lastHurtBy: string;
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
const map = CORAL_ISLES;
const idleInput = (): Input => ({ seq: 0, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: 0 });

export class SkySim {
  tick = 0;
  pilots = new Map<string, Pilot>();
  missiles = new Map<string, Missile>();
  events: SimEvent[] = [];
  readonly map = map;
  private nextId = 1;

  constructor(private fill = FILL_PILOTS, readonly random: () => number = Math.random) {}

  // --- Joining and leaving --------------------------------------------------------
  addPilot(id: string, name: string, opts: { bot?: boolean; touch?: boolean } = {}): Pilot {
    const p: Pilot = {
      id, name, bot: opts.bot ? createBrain(this.random) : null, touch: !!opts.touch,
      s: createFlight(), hp: HEALTH.max, alive: false, respawnIn: 0, protect: 0,
      missiles: MISSILE.carried, reloads: [], flareIn: 0, immune: 0,
      lockId: "", lockT: 0, lockLost: 0,
      score: 0, kills: 0, deaths: 0, streak: 0, deathsInARow: 0,
      lastHurtAt: -1e9, lastHurtBy: "", nemesis: "", damage: new Map(), boosting: false, firing: false,
      queue: [], tokens: 0, starved: 0, ack: -1, input: idleInput(), buttons: 0,
      hist: new Float64Array(HIST * HIST_STRIDE), histFrom: 0,
      closeIn: 0, closePending: 0, gates: new Map(),
    };
    this.pilots.set(id, p);
    this.spawn(p, !opts.bot); // a new human starts behind a bot: a target in the first seconds
    if (!opts.bot) this.balanceBots();
    return p;
  }

  removePilot(id: string) {
    const p = this.pilots.get(id);
    if (!p) return;
    this.pilots.delete(id);
    for (const m of this.missiles.values()) if (m.target === id) m.target = "";
    for (const o of this.pilots.values()) {
      if (o.lockId === id) this.dropLock(o);
      if (o.nemesis === id) o.nemesis = "";
      if (o.lastHurtBy === id) o.lastHurtBy = "";
      o.damage.delete(id);
    }
    if (!p.bot) this.balanceBots();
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
    const bots = [...this.pilots.values()].filter((p) => p.bot);
    // The one nobody is fighting goes first.
    bots.sort((a, b) => Number(a.alive) - Number(b.alive) || a.score - b.score);
    while (bots.length > want) this.removePilot(bots.shift().id);
    for (let n = bots.length; n < want; n++) {
      const used = new Set([...this.pilots.values()].map((p) => p.name));
      const free = BOT_NAMES.filter((b) => !used.has(b));
      this.addPilot(`bot-${this.nextId++}`, free[Math.floor(this.random() * free.length)], { bot: true });
    }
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
    for (const p of this.pilots.values()) {
      if (p.bot) {
        if (p.alive) this.fly(p, thinkBot(this, p) as Input);
      } else this.consume(p);
      this.recover(p);
    }
    this.stepMissiles();
    for (const p of this.pilots.values()) {
      if (p.alive) {
        this.updateLock(p);
        this.closeCalls(p);
      }
      this.record(p);
    }
  }

  private consume(p: Pilot) {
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
    const from = { x: s.x, y: s.y, z: s.z };
    const shot = stepFlight(s, input);
    p.boosting = isBoosting(s, input);
    p.firing = !!(input.buttons & BTN.FIRE) && !s.hot && !s.auto;
    const pressed = input.buttons & ~p.buttons;
    p.buttons = input.buttons;
    if (shot) {
      p.protect = 0;
      this.fireGuns(p, input);
    }
    if (pressed & BTN.MISSILE) this.fireMissile(p);
    if (pressed & BTN.FLARE) this.fireFlares(p);
    if (!p.alive) return;
    if (this.map.hits(s.x, s.y, s.z, JET_RADIUS)) {
      const recent = (this.tick - p.lastHurtAt) * STEP < SCORE.creditWindow;
      this.takeDown(p, recent ? this.pilots.get(p.lastHurtBy) : undefined, "crash");
      return;
    }
    this.stuntGates(p, from);
  }

  // Timers, repair and respawning.
  private recover(p: Pilot) {
    if (!p.alive) {
      p.respawnIn -= STEP;
      if (p.respawnIn <= 0) this.spawn(p, false);
      return;
    }
    p.protect = Math.max(0, p.protect - STEP);
    p.flareIn = Math.max(0, p.flareIn - STEP);
    p.immune = Math.max(0, p.immune - STEP);
    p.closeIn = Math.max(0, p.closeIn - STEP);
    if ((this.tick - p.lastHurtAt) * STEP >= HEALTH.regenDelay) p.hp = Math.min(HEALTH.max, p.hp + HEALTH.regen * STEP);
    for (let i = p.reloads.length - 1; i >= 0; i--) {
      p.reloads[i] -= STEP;
      if (p.reloads[i] <= 0) {
        p.reloads.splice(i, 1);
        p.missiles++;
      }
    }
  }

  // --- Spawning -----------------------------------------------------------------------
  spawn(p: Pilot, nearBot: boolean) {
    const others = [...this.pilots.values()].filter((o) => o !== p && o.alive);
    const comeback = p.deathsInARow >= 2;
    let at: Vec & { yaw: number };
    const bots = others.filter((o) => o.bot && !o.s.auto && o.s.y > 90);
    if ((nearBot || comeback) && bots.length) {
      // Behind a bot, flying the same way.
      const b = bots[Math.floor(this.random() * bots.length)].s;
      const d = forward(b.yaw, 0, { x: 0, y: 0, z: 0 });
      at = { x: b.x - d.x * 480, y: b.y + 60, z: b.z - d.z * 480, yaw: b.yaw };
    }
    if (!at || !this.clearSpawn(at)) {
      // The ring slot furthest from everybody.
      const ring = this.map.spawnRing;
      let best = -1;
      for (let i = 0; i < ring.slots; i++) {
        const a = (i / ring.slots) * Math.PI * 2;
        const c = { x: Math.cos(a) * ring.radius, y: ring.y + this.random() * 60, z: Math.sin(a) * ring.radius };
        let near = 1e9;
        for (const o of others) near = Math.min(near, Math.hypot(o.s.x - c.x, o.s.z - c.z));
        near = Math.min(near, 1200) + this.random() * 500;
        if (near > best) {
          best = near;
          at = { ...c, yaw: wrapAngle(yawOf(-c.x, -c.z) + (this.random() - 0.5) * 0.8) };
        }
      }
    }
    p.s = createFlight(at.x, at.y, at.z, at.yaw, 0);
    p.hp = HEALTH.max;
    p.alive = true;
    p.protect = comeback ? PROTECT.comeback : PROTECT.spawn;
    p.missiles = MISSILE.carried;
    p.reloads = [];
    p.flareIn = 0;
    p.immune = 0;
    p.damage.clear();
    p.lastHurtAt = -1e9;
    p.lastHurtBy = "";
    p.histFrom = this.tick;
    p.starved = -SPAWN_WAIT; // the first input of a new life is a round trip away
    p.closePending = 0;
    this.dropLock(p);
    this.events.push({ type: "spawn", to: p.id, data: { yaw: at.yaw } });
  }

  private clearSpawn(at: Vec & { yaw: number }) {
    if (Math.hypot(at.x, at.z) > 1850) return false;
    const d = forward(at.yaw, 0, { x: 0, y: 0, z: 0 });
    for (let k = 0; k <= 500; k += 50) if (this.map.hits(at.x + d.x * k, at.y, at.z + d.z * k, 30)) return false;
    return true;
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
      if (o === p || !o.alive || o.protect > 0) continue;
      targets.push({ ...this.positionAt(o, view), p: o });
    }
    const cone = p.bot ? ASSIST.desktop : p.touch ? ASSIST.touch : ASSIST.desktop;
    const aimed = pickAssist(s, dir, targets, cone, GUN.range);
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
    if (hit && this.map.clear(s, hitAt)) this.hurt(hit, p, GUN.damage, "guns");
  }

  // --- Missiles and flares ---------------------------------------------------------------------
  private dropLock(p: Pilot) {
    p.lockId = "";
    p.lockT = 0;
    p.lockLost = 0;
  }

  canLock(p: Pilot, o: Pilot, dir: Vec): boolean {
    if (!o || o === p || !o.alive || o.protect > 0 || o.immune > 0) return false;
    if (Math.hypot(o.s.x - p.s.x, o.s.y - p.s.y, o.s.z - p.s.z) > MISSILE.lockRange) return false;
    if (angleTo(p.s, dir, o.s) > MISSILE.lockCone) return false;
    return this.map.clear(p.s, o.s) && !this.map.cloudBetween(p.s, o.s);
  }

  private updateLock(p: Pilot) {
    if (p.missiles < 1 || p.s.auto) return this.dropLock(p);
    const dir = gunDirection(p.s, p.input.aimYaw, p.input.aimPitch, { x: 0, y: 0, z: 0 });
    if (p.lockId) {
      const o = this.pilots.get(p.lockId);
      if (this.canLock(p, o, dir)) {
        p.lockT = Math.min(MISSILE.lockTime, p.lockT + STEP);
        p.lockLost = 0;
        return;
      }
      p.lockLost += STEP;
      if (o && o.alive && o.immune <= 0 && p.lockLost < MISSILE.lockGrace) return;
      this.dropLock(p);
    }
    let best = Infinity;
    for (const o of this.pilots.values()) {
      if (!o.alive || o === p) continue;
      const a = angleTo(p.s, dir, o.s);
      if (a < best && a <= MISSILE.lockCone && this.canLock(p, o, dir)) {
        best = a;
        p.lockId = o.id;
      }
    }
  }

  private fireMissile(p: Pilot) {
    if (p.missiles < 1 || p.lockT < MISSILE.lockTime - 1e-6 || p.s.auto) return;
    p.missiles--;
    p.reloads.push(MISSILE.reload);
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
      const target = m.target ? this.pilots.get(m.target) : undefined;
      if (target && target.alive && !this.map.inCloud(target.s)) {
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

      let boom = m.life <= 0 || m.y < 0 || this.map.hits(m.x, m.y, m.z, 1);
      for (const o of this.pilots.values()) {
        // Only the locked jet: a stray missile never surprises a bystander.
        if (!o.alive || o.id !== m.target) continue;
        // Closest point of this step's path to the jet (a missile covers ~10 m per step).
        const L = MISSILE.speed * STEP;
        const along = clamp((o.s.x - from.x) * d.x + (o.s.y - from.y) * d.y + (o.s.z - from.z) * d.z, 0, L);
        const miss = Math.hypot(o.s.x - from.x - d.x * along, o.s.y - from.y - d.y * along, o.s.z - from.z - d.z * along);
        if (miss > MISSILE.fuse) continue;
        boom = true;
        const owner = this.pilots.get(m.owner);
        this.hurt(o, owner, MISSILE.damage, "missile");
        break;
      }
      if (boom) {
        this.missiles.delete(m.id);
        this.events.push({ type: "boom", data: { x: m.x, y: m.y, z: m.z } });
      }
    }
  }

  // --- Damage and takedowns ------------------------------------------------------------------------
  hurt(v: Pilot, by: Pilot | undefined, amount: number, weapon: Weapon) {
    if (!v.alive || v.protect > 0 || by === v) return;
    v.hp -= amount;
    v.lastHurtAt = this.tick;
    if (by) {
      v.lastHurtBy = by.id;
      const d = v.damage.get(by.id);
      const fresh = d && (this.tick - d.at) * STEP < SCORE.assistWindow;
      v.damage.set(by.id, { amount: (fresh ? d.amount : 0) + amount, at: this.tick });
      this.events.push({ type: "hit", to: by.id, data: { id: v.id, amount, weapon } });
    }
    this.events.push({ type: "hurt", to: v.id, data: { by: by?.id ?? "", amount, weapon } });
    if (v.hp <= 0) this.takeDown(v, by, weapon);
  }

  takeDown(v: Pilot, by: Pilot | undefined, weapon: Weapon) {
    if (!v.alive) return;
    if (by === v) by = undefined;
    v.alive = false;
    v.hp = 0;
    v.deaths++;
    v.deathsInARow++;
    v.respawnIn = RESPAWN.delay;
    v.boosting = v.firing = false;
    this.dropLock(v);
    const lostStreak = v.streak;
    v.streak = 0;
    let points = 0;
    let payback = false;
    let bounty = false;
    let streak = 0;
    if (by) {
      payback = by.nemesis === v.id;
      bounty = lostStreak >= SCORE.bountyStreak;
      points = v.bot ? SCORE.botTakedown : SCORE.takedown;
      if (payback) {
        points += SCORE.payback;
        by.nemesis = "";
      }
      if (bounty) points += SCORE.bounty;
      by.score += points;
      by.kills++;
      by.streak++;
      by.deathsInARow = 0;
      if (STREAKS.includes(by.streak)) streak = by.streak;
      v.nemesis = by.id;
    }
    const assists: string[] = [];
    for (const [id, d] of v.damage) {
      const o = this.pilots.get(id);
      if (!o || o === by || d.amount < SCORE.assistDamage || (this.tick - d.at) * STEP > SCORE.assistWindow) continue;
      o.score += SCORE.assist;
      assists.push(id);
    }
    v.damage.clear();
    this.events.push({
      type: "down",
      data: {
        id: v.id, by: by?.id ?? "", weapon, points, payback, bounty, streak, assists,
        x: v.s.x, y: v.s.y, z: v.s.z,
      },
    });
  }

  // --- Bonuses ----------------------------------------------------------------------------------------
  private bonus(p: Pilot, kind: string, points: number, name = "") {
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
    let near = (land > 6 && s.y - land < CLOSE.ground) || this.map.hits(s.x, s.y, s.z, CLOSE.ground);
    if (!near) {
      for (const o of this.pilots.values()) {
        if (o === p || !o.alive || Math.abs(o.s.x - s.x) > CLOSE.jet) continue;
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
