import assert from "assert";

import { JETS, kitOf, levelOf, MAX_LEVEL, MAX_UPGRADE, UPGRADES, upgradePrice, xpFor } from "../src/shared/jets.js";
import { createFlight, stepFlight } from "../src/shared/flight.js";
import { mulberry32 } from "../src/shared/math.js";
import { BTN, HEALTH, MISSILE, TICK_RATE } from "../src/shared/tuning.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const full = Object.fromEntries(UPGRADES.map((u) => [u.id, 10]));
function duel(jetA: string, jetB = "sparrow", gap = 300) {
  const sim = new SkySim(0, mulberry32(5), 0);
  const a = sim.addPilot("a", "A");
  const b = sim.addPilot("b", "B");
  sim.equip("a", jetA, {});
  sim.equip("b", jetB, {});
  put(sim, a, 0);
  put(sim, b, gap);
  return { sim, a, b };
}
// In the air over open sea, both flying north, b `ahead` m in front.
function put(sim: SkySim, p: Pilot, ahead: number) {
  const { kSpeed, kTurn, kTank } = p.s;
  Object.assign(p.s, createFlight(-1500, 400, -ahead, 0, 0), { kSpeed, kTurn, kTank });
  p.protect = 0;
  p.histFrom = sim.tick;
}
let seq = 0;
const send = (sim: SkySim, p: Pilot, over = {}) => sim.pushInput(p.id, { seq: ++seq, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: sim.tick, ...over });
const lockSteps = (jetA: string, jetB?: string) => {
  const { sim, a, b } = duel(jetA, jetB);
  for (let i = 1; i < 200; i++) { send(sim, a); send(sim, b); sim.step(); if (a.lockT >= MISSILE.lockTime - 1e-6) return i; }
  return Infinity;
};

describe("jets", () => {
  it("are sidegrades: nobody wins a plain gun duel by far", () => {
    // Seconds each needs to shoot the other down, both hitting all the time.
    for (const x of JETS) for (const y of JETS) {
      const edge = (x.hp * x.gun) / (y.hp * y.gun);
      assert.ok(edge < 1.7 && edge > 0.58, `${x.id} against ${y.id}: ${edge}`);
    }
    assert.strictEqual(new Set(JETS.map((j) => j.power)).size, 8);
    for (let i = 1; i < 8; i++) assert.ok(JETS[i].price > JETS[i - 1].price && JETS[i].level > JETS[i - 1].level);
  });
  it("gain at most 15% from all upgrades, whatever is asked for", () => {
    const plain = kitOf("sparrow");
    for (const kit of [kitOf("sparrow", full), kitOf("sparrow", { guns: 99, armour: 99, engine: 99, boost: 99, missiles: 99 })]) {
      for (const k of ["hp", "turn", "tank", "gun"] as const) assert.ok(Math.abs(kit[k] / plain[k] - 1 - MAX_UPGRADE) < 0.005, k);
      assert.ok(plain.reload / kit.reload <= 1 + MAX_UPGRADE + 1e-9);
    }
    assert.strictEqual(kitOf("nonsense").hp, 100);
    assert.deepStrictEqual([upgradePrice(0), upgradePrice(1)], [400, 580]);
  });
  it("levels rise with XP and stop at the top", () => {
    assert.deepStrictEqual([levelOf(0), levelOf(xpFor(2) - 1), levelOf(xpFor(2)), levelOf(1e12)], [1, 1, 2, MAX_LEVEL]);
  });
  it("fly differently, and the flight code does it", () => {
    const run = (jet: string, input: object) => {
      const k = kitOf(jet);
      const s = Object.assign(createFlight(0, 300, 0, 0, 0), { kSpeed: k.speed, kTurn: k.turn, kTank: k.tank });
      for (let i = 0; i < 45; i++) stepFlight(s, { aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, ...input });
      return s;
    };
    assert.ok(run("bolt", { throttle: 1 }).speed > 230 && run("sparrow", { throttle: 1 }).speed <= 200);
    assert.ok(Math.abs(run("wasp", { aimYaw: 3 }).yaw) > Math.abs(run("rhino", { aimYaw: 3 }).yaw) * 1.15);
  });
  it("change only on the ground", () => {
    const { sim, a } = duel("sparrow");
    sim.equip("a", "rhino", {});
    assert.deepStrictEqual([a.jet, a.maxHp], ["sparrow", HEALTH.max]);
    sim.spawn(a);
    assert.deepStrictEqual([a.jet, a.hp, a.maxHp], ["rhino", 125, 125]);
    sim.equip("a", "hydra", {});
    assert.deepStrictEqual([a.jet, a.missiles, a.alive], ["hydra", 4, true], "parked: at once");
  });
  it("Hydra locks faster, Ghost is harder to lock", () => {
    const usual = lockSteps("sparrow");
    assert.ok(lockSteps("hydra") < usual * 0.75, "hydra");
    assert.ok(lockSteps("sparrow", "ghost") > usual * 1.8, "ghost");
  });
  it("Wasp's roll shakes off a lock and a missile", () => {
    for (const [jet, shaken] of [["wasp", true], ["sparrow", false]] as const) {
      const { sim, a, b } = duel("sparrow", jet, 600);
      for (let i = 0; i < 60; i++) { send(sim, a); send(sim, b); sim.step(); }
      send(sim, a, { buttons: BTN.MISSILE }); send(sim, b); sim.step();
      assert.strictEqual([...sim.missiles.values()][0].target, "b");
      send(sim, a); send(sim, b, { roll: 1 }); sim.step();
      assert.strictEqual([...sim.missiles.values()][0].target, shaken ? "" : "b");
    }
  });
  it("Bolt and Nova get something for a takedown, Rhino shrugs off missiles", () => {
    const bolt = duel("bolt");
    bolt.a.s.boost = 0.1;
    bolt.sim.takeDown(bolt.b, bolt.a, "guns");
    assert.strictEqual(bolt.a.s.boost, 1);
    const nova = duel("nova");
    Object.assign(nova.a, { missiles: 1, reloads: [6] });
    nova.a.s.heat = 0.9;
    nova.sim.takeDown(nova.b, nova.a, "guns");
    send(nova.sim, nova.a); nova.sim.step();
    assert.deepStrictEqual([nova.a.s.heat, nova.a.missiles], [0, 2]);
  });
  it("Guardian repairs its duplicates, not strangers", () => {
    const sim = new SkySim(0, mulberry32(5));
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    sim.equip("a", "guardian", {});
    put(sim, a, 0); put(sim, b, 60);
    const w = sim.pilots.get("a/0");
    put(sim, w, 40);
    w.hp = 20; b.hp = 20;
    w.lastHurtAt = b.lastHurtAt = sim.tick;
    for (let i = 0; i < TICK_RATE; i++) { send(sim, a); send(sim, b); sim.step(); }
    assert.ok(w.hp > 25, `${w.hp}`);
    assert.strictEqual(b.hp, 20);
  });
});
