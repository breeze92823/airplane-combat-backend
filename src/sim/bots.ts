import { ARENA, BTN, GROUND, GUN, MISSILE, STEP } from "../shared/tuning.js";
import { angleTo } from "../shared/combat.js";
import { clamp, forward, pitchOf, wrapAngle, yawOf } from "../shared/math.js";
import type { Input, Pilot, SkySim, Vec } from "./world.js";

// Bot pilots. They fly through exactly the same input -> stepFlight path as humans, with worse aim.

export const BOT_NAMES = [
  "Biscuit", "Turbo Toast", "Captain Puff", "Waffles", "Skidmark", "Noodle", "Major Bump", "Pickle", "Zigzag", "Cloudy",
  "Sir Loops", "Marmalade", "Bonk", "Gizmo", "Peanut", "Wobbles", "Jellybean", "Dash", "Crumpet", "Sprocket",
];

export interface Brain {
  skill: number; // 0..1
  spread: number; // times the normal gun spread
  target: string;
  retarget: number; // s until it looks for someone else
  wobble: number; // phase of the aiming error
  burst: number; // s left of this burst (> 0) or pause (< 0)
  breakaway: number; // s left flying away after a pass
  away: { yaw: number; pitch: number };
  flareDelay: number; // s it takes to notice a missile
  roam: Vec;
}

export function createBrain(random: () => number): Brain {
  const skill = 0.15 + random() * 0.65;
  return {
    skill, spread: 2.3 - skill * 0.9, target: "", retarget: 0, wobble: random() * 100, burst: -random(),
    breakaway: 0, away: { yaw: 0, pitch: 0 }, flareDelay: 0, roam: { x: 0, y: 300, z: 0 },
  };
}

const d: Vec = { x: 0, y: 0, z: 0 };
const probe: Vec = { x: 0, y: 0, z: 0 };

// Turns an aim into one that does not fly into land. Returns true when it had to.
function avoid(sim: SkySim, p: Pilot, aim: { yaw: number; pitch: number }): boolean {
  const s = p.s;
  forward(s.yaw, Math.min(s.pitch, aim.pitch), d);
  for (const t of [0.5, 1.1, 1.8, 2.6]) {
    const k = s.speed * t;
    probe.x = s.x + d.x * k;
    probe.y = s.y + d.y * k;
    probe.z = s.z + d.z * k;
    if (!sim.map.hits(probe.x, probe.y, probe.z, 26)) continue;
    // Climb, and turn to whichever side is lower.
    const l = sim.map.heightAt(s.x - Math.sin(s.yaw + 0.7) * k, s.z - Math.cos(s.yaw + 0.7) * k);
    const r = sim.map.heightAt(s.x - Math.sin(s.yaw - 0.7) * k, s.z - Math.cos(s.yaw - 0.7) * k);
    aim.yaw = s.yaw + (l < r ? 0.8 : -0.8);
    aim.pitch = t < 1.5 ? 1.1 : 0.75;
    return true;
  }
  return false;
}

// Flies a jet whose player is away: gentle circles, clear of land.
export function safeInput(sim: SkySim, p: Pilot): Partial<Input> {
  const aim = { yaw: p.s.yaw + 0.25, pitch: clamp((260 - p.s.y) / 400, -0.3, 0.3) };
  aim.yaw = sim.map.steerClear(p.s.x, p.s.z, aim.yaw, p.base);
  avoid(sim, p, aim);
  return { aimYaw: wrapAngle(aim.yaw), aimPitch: aim.pitch, throttle: 0 };
}

function chooseTarget(sim: SkySim, p: Pilot, b: Brain) {
  // Nearest first, but no more than two bots per human, and some randomness so they spread out.
  const chasers = new Map<string, number>();
  for (const o of sim.pilots.values()) if (o.bot && o !== p && o.alive) chasers.set(o.bot.target, (chasers.get(o.bot.target) ?? 0) + 1);
  let best = Infinity;
  b.target = "";
  for (const o of sim.pilots.values()) {
    if (o === p || !o.alive || o.protect > 0 || sim.safe(o)) continue;
    const n = chasers.get(o.id) ?? 0;
    if (!o.bot && n >= 2) continue;
    const cost = Math.hypot(o.s.x - p.s.x, o.s.y - p.s.y, o.s.z - p.s.z) * (0.6 + sim.random() * 0.8) * (1 + n * 0.5);
    if (cost < best) {
      best = cost;
      b.target = o.id;
    }
  }
}

export function thinkBot(sim: SkySim, p: Pilot): Input {
  const b = p.bot;
  const s = p.s;
  if (s.ground) {
    // On its runway: take off after a second or two, not all in the same moment.
    const go = s.ground === GROUND.PARKED && sim.random() < STEP / 1.5;
    p.input = { seq: 0, aimYaw: s.yaw, aimPitch: 0, throttle: 0, roll: 0, buttons: go ? BTN.LAUNCH : 0, view: sim.tick };
    return p.input;
  }
  b.wobble += STEP;
  b.retarget -= STEP;
  let target = sim.pilots.get(b.target);
  if (b.retarget <= 0 || !target?.alive || sim.safe(target)) {
    chooseTarget(sim, p, b);
    b.retarget = 4 + sim.random() * 5;
    target = sim.pilots.get(b.target);
    b.roam = { x: (sim.random() - 0.5) * 2400, y: 180 + sim.random() * 260, z: (sim.random() - 0.5) * 2400 };
  }

  const aim = { yaw: s.yaw, pitch: s.pitch };
  let throttle = 0;
  let buttons = 0;
  let roll = 0;
  const goal = target ? target.s : b.roam;
  const x = goal.x - s.x;
  const y = goal.y - s.y;
  const z = goal.z - s.z;
  const dist = Math.hypot(x, y, z);

  if (b.breakaway > 0) {
    b.breakaway -= STEP;
    aim.yaw = b.away.yaw;
    aim.pitch = b.away.pitch;
    throttle = 1;
  } else {
    const miss = (1.2 - b.skill) * 0.05;
    aim.yaw = yawOf(x, z) + Math.sin(b.wobble * 1.7) * miss;
    aim.pitch = clamp(pitchOf(x, y, z), -0.9, 0.9) + Math.sin(b.wobble * 2.3 + 1) * miss;
    throttle = dist > 750 ? 1 : dist < 240 ? -1 : 0;
    if (target && dist < 110) {
      // Too close: break off to one side and come around again.
      b.breakaway = 1.6 + sim.random() * 1.6;
      b.away = { yaw: s.yaw + (sim.random() < 0.5 ? 1 : -1) * (0.8 + sim.random()), pitch: sim.random() * 0.5 - 0.05 };
    }
  }

  // Under fire: roll and jink now and then, better pilots more often.
  if ((sim.tick - p.lastHurtAt) * STEP < 0.5 && sim.random() < (0.3 + b.skill) * STEP * 2) {
    roll = sim.random() < 0.5 ? 1 : -1;
    if (b.breakaway <= 0 && sim.random() < 0.5) {
      b.breakaway = 0.8 + sim.random();
      b.away = { yaw: s.yaw + (sim.random() - 0.5) * 2.4, pitch: (sim.random() - 0.4) * 0.8 };
    }
  }

  // Flares: notice an incoming missile after a moment, sometimes not at all.
  let hunted = false;
  for (const m of sim.missiles.values()) if (m.target === p.id) hunted = true;
  if (!hunted) b.flareDelay = 0.9 + sim.random() * (3.2 - b.skill * 2);
  else {
    b.flareDelay -= STEP;
    if (b.flareDelay <= 0 && p.flareIn <= 0) buttons |= BTN.FLARE;
  }

  aim.pitch = Math.max(aim.pitch, clamp((45 - s.y) / 60, -1, 0.5)); // stay off the water
  if (Math.hypot(s.x, s.z) > ARENA.warn - 100) aim.yaw = yawOf(-s.x, -s.z);
  aim.yaw = sim.map.steerClear(s.x, s.z, aim.yaw, p.base);
  const busy = avoid(sim, p, aim);

  if (target?.alive && !busy) {
    forward(s.yaw, s.pitch, d);
    const off = angleTo(s, d, target.s);
    b.burst -= STEP;
    if (b.burst < -0.4 - (1 - b.skill) * 1.3) b.burst = 0.5 + sim.random() * 0.8;
    if (b.burst > 0 && off < 0.1 && dist < GUN.range * 0.85 && target.protect <= 0) buttons |= BTN.FIRE;
    // A complete lock is used after a random pause; people get a breather between missiles.
    const breather = target.bot ? 0 : 9;
    const last = lastMissileAt.get(target) ?? -1e9;
    if (p.lockT >= MISSILE.lockTime - 1e-6 && (sim.tick - last) * STEP > breather && sim.random() < (0.2 + b.skill * 0.4) * STEP) {
      buttons |= BTN.MISSILE;
      if (p.lockId === target.id) lastMissileAt.set(target, sim.tick);
    }
  }

  const input = { seq: 0, aimYaw: wrapAngle(aim.yaw), aimPitch: aim.pitch, throttle, roll, buttons, view: sim.tick };
  p.input = input;
  return input;
}

const lastMissileAt = new WeakMap<Pilot, number>();
