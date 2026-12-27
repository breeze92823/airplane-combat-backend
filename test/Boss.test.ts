import assert from "assert";

import { BOSS, BOSS_PARTS, bossAt, bossId, CORE, hitsBoss, isBossRound } from "../src/shared/boss.js";
import { createFlight } from "../src/shared/flight.js";
import { mulberry32, wrapAngle } from "../src/shared/math.js";
import { BTN, CASH, TICK_RATE } from "../src/shared/tuning.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const ofType = (sim: SkySim, type: string) => sim.events.filter((e) => e.type === type);
function setup(fill = 0, wings = 0, seed = 7) {
  const sim = new SkySim(fill, mulberry32(seed), wings);
  sim.rounds = true;
  sim.round = BOSS.every - 1;
  const a = sim.addPilot("a", "A", { manual: true });
  const b = fill ? null : sim.addPilot("b", "B", { manual: true });
  sim.over = true;
  sim.left = 0;
  sim.step(); // the boss round begins
  return { sim, a, b };
}
let seq = 0;
// 300 m from a part, on its outer side, looking at it and shooting.
function shoot(sim: SkySim, p: Pilot, i: number, buttons: number = BTN.FIRE) {
  const t = sim.boss.parts[i].s, { at } = sim.boss;
  let x = t.x - at.x, y = t.y - at.y, z = t.z - at.z;
  const len = Math.hypot(x, y, z);
  x /= len; y /= len; z /= len;
  const yaw = Math.atan2(x, z), pitch = -Math.asin(y);
  Object.assign(p.s, createFlight(t.x + x * 300, t.y + y * 300, t.z + z * 300, yaw, pitch));
  p.protect = 1;
  p.histFrom = sim.tick;
  sim.pushInput(p.id, { seq: ++seq, aimYaw: yaw, aimPitch: pitch, throttle: 0, roll: 0, buttons, view: sim.tick });
}

describe("boss airship", () => {
  it("comes every fifth round, and leaves when that round is over", () => {
    assert.deepStrictEqual([1, 4, 5, 6, 10].map((no) => isBossRound(no)), [false, false, true, false, true]);
    const { sim } = setup();
    assert.strictEqual(sim.round, 5);
    assert.ok(sim.boss);
    assert.deepStrictEqual(ofType(sim, "round").at(-1).data, { no: 5, boss: true });
    sim.left = 0; sim.step();
    assert.strictEqual(ofType(sim, "results").at(-1).data.boss, "away");
    sim.left = 0; sim.step();
    assert.strictEqual(sim.boss, null);
  });
  it("flies clear of the land and of every base", () => {
    const { sim } = setup();
    const at = { x: 0, y: 0, z: 0, yaw: 0 };
    for (let t = 0; t < 300; t += 2) {
      bossAt(t, at);
      assert.ok(at.y - BOSS.hull.y - 30 > sim.map.heightAt(at.x, at.z) + 20, `t ${t}`);
      for (const b of sim.map.bases) assert.ok(Math.hypot(b.x - at.x, b.z - at.z) > 450 + BOSS.hull.z);
      const ahead = bossAt(t + 0.1, { x: 0, y: 0, z: 0, yaw: 0 });
      assert.ok(Math.abs(wrapAngle(Math.atan2(-(ahead.x - at.x), -(ahead.z - at.z)) - at.yaw)) < 0.01, "bow first");
    }
    assert.ok(hitsBoss(bossAt(9, at), at.x, at.y, at.z, 1) && !hitsBoss(at, at.x, at.y + 60, at.z, 4));
  });
  it("nobody can hurt or lock another pilot meanwhile", () => {
    const { sim, a, b } = setup();
    Object.assign(b.s, createFlight(0, 600, 0, 0, 0));
    b.protect = 0;
    sim.hurt(b, a, 30, "guns");
    assert.strictEqual(b.hp, b.maxHp);
    assert.ok(!sim.canLock(a, b, { x: 0, y: 0, z: -1 }));
  });
  it("guns wear down a part; the core only opens when everything else is gone", () => {
    const { sim, a } = setup();
    for (let i = 0; i < 45; i++) { shoot(sim, a, CORE); sim.step(); }
    assert.strictEqual(sim.boss.hp[CORE], sim.boss.max[CORE], "shut");
    for (let i = 0; i < 60; i++) { shoot(sim, a, 4); sim.step(); }
    assert.ok(sim.boss.hp[4] < sim.boss.max[4], "engine");
    assert.ok(a.score > 0 && a.bossDamage > 0);
    sim.boss.hp = sim.boss.hp.map((h, i) => (i === CORE ? h : 0));
    for (let i = 0; i < 60; i++) { shoot(sim, a, CORE); sim.step(); }
    assert.ok(sim.boss.hp[CORE] < sim.boss.max[CORE], "open");
  });
  it("missiles lock on parts and hit them", () => {
    const { sim, a } = setup();
    for (let i = 0; i < 50 && a.lockT < 1.19; i++) { shoot(sim, a, 5, 0); sim.step(); }
    assert.strictEqual(a.lockId, bossId(5));
    shoot(sim, a, 5, BTN.MISSILE); sim.step();
    for (let i = 0; i < 90; i++) { shoot(sim, a, 5, 0); sim.step(); }
    assert.ok(sim.boss.max[5] - sim.boss.hp[5] >= 40);
  });
  it("pays everybody with a share, a bit more for the last hit, and ends the round early", () => {
    const { sim, a, b } = setup();
    const hit = (p: Pilot, i: number, n: number) => (sim as any).hitBoss(i, p, n, "guns");
    for (let i = 0; i < CORE; i++) hit(a, i, 1e6);
    assert.strictEqual(a.cash, CASH.bossPart * CORE);
    hit(b, CORE, sim.boss.hp[CORE] - 1);
    sim.addPilot("c", "C", { manual: true }); // did nothing
    hit(a, CORE, 50);
    assert.strictEqual(a.cash, CASH.bossPart * CORE + CASH.boss + CASH.bossFinal);
    assert.deepStrictEqual([b.cash, sim.pilots.get("c").cash], [CASH.boss, 0]);
    assert.ok(sim.left <= BOSS.ending);
    hit(a, CORE, 50);
    assert.strictEqual(ofType(sim, "part").length, BOSS_PARTS.length, "only once");
    for (let i = 0; i < (BOSS.ending + 0.2) * TICK_RATE; i++) sim.step();
    assert.deepStrictEqual([sim.over, ofType(sim, "results").at(-1).data.boss], [true, "down"]);
  });
  it("its turrets shoot back, and flying into it is a crash", () => {
    const { sim, a } = setup();
    let lost = 0;
    for (let i = 0; i < 300; i++) {
      shoot(sim, a, 0, 0);
      a.protect = 0;
      a.hp = a.maxHp;
      sim.step();
      lost += a.maxHp - a.hp;
    }
    assert.ok(lost / 10 > 3 && lost / 10 < 30, `${lost / 10} hp/s`);
    Object.assign(a.s, createFlight(sim.boss.at.x, sim.boss.at.y, sim.boss.at.z, 0, 0));
    sim.pushInput("a", { seq: ++seq, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: sim.tick });
    sim.step();
    assert.ok(!a.alive);
  });
  it("bots alone do a good part of the work, but need a player for the rest", () => {
    const done: number[] = [];
    const crashes: number[] = [];
    for (const seed of [1, 2, 3]) {
      const { sim } = setup(5, 2, seed);
      const all = sim.boss.max.reduce((n, h) => n + h, 0);
      while (!sim.over) sim.step();
      done.push(1 - sim.boss.hp.reduce((n, h) => n + h, 0) / all);
      crashes.push(ofType(sim, "down").filter((e) => e.data.weapon === "crash").length);
    }
    console.log(`      bots did ${done.map((d) => `${Math.round(d * 100)}%`).join(", ")}, crashes ${crashes.join(", ")}`);
    const mean = done.reduce((a, b) => a + b) / 3;
    assert.ok(mean > 0.35 && mean < 0.85, `${mean}`);
    assert.ok(Math.max(...crashes) < 14);
  });
});
