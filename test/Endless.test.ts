import assert from "assert";

import { BOSS, bossId, CORE } from "../src/shared/boss.js";
import { createFlight } from "../src/shared/flight.js";
import { DAILY_CASH, dailyGoals, WEEKLY } from "../src/shared/goals.js";
import { mulberry32 } from "../src/shared/math.js";
import { CASH, ENDLESS, ROUND, TICK_RATE } from "../src/shared/tuning.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const ofType = (sim: SkySim, type: string) => sim.events.filter((e) => e.type === type);
const run = (sim: SkySim, s: number) => { for (let i = 0; i < Math.round(s * TICK_RATE); i++) sim.step(); };
function setup(fill = 0) {
  const sim = new SkySim(fill, mulberry32(4), 0);
  sim.endless = true;
  const a = sim.addPilot("a", "A", { manual: true });
  const b = fill ? null : sim.addPilot("b", "B", { manual: true });
  return { sim, a, b };
}
const fly = (p: Pilot, x = -1400) => { Object.assign(p.s, createFlight(x, 700, 1400, 0, 0)); p.protect = 0; };

describe("endless play", () => {
  it("is what is on, and never stops, ends or sends anybody home", () => {
    assert.strictEqual(ROUND.on, false);
    const { sim, a } = setup(5);
    a.score = 500;
    const life = ofType(sim, "spawn").filter((e) => e.to === "a").length;
    run(sim, 60);
    sim.bossLeft = 1e9;
    sim.tick += 3600 * TICK_RATE; // an hour later
    run(sim, 30);
    assert.deepStrictEqual([sim.over, a.score, ofType(sim, "results").length, ofType(sim, "round").length], [false, 500, 0, 0]);
    assert.strictEqual(ofType(sim, "spawn").filter((e) => e.to === "a").length, life);
    assert.strictEqual(sim.worth, 1);
  });
  it("pays for time in the air, not for standing around", () => {
    const { sim, a, b } = setup();
    fly(a);
    a.flown = ENDLESS.payEvery * 60 - 1;
    b.flown = a.flown;
    for (let i = 0, seq = 0; i < 2 * TICK_RATE; i++) {
      for (const p of [a, b]) sim.pushInput(p.id, { seq: ++seq, aimYaw: p.s.yaw, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: sim.tick });
      sim.step();
    }
    assert.deepStrictEqual([a.cash, b.cash, ofType(sim, "minute").length], [ENDLESS.pay, 0, 1]);
  });
  it("the airship comes and goes by itself, and fights stop while it is here", () => {
    const { sim, a, b } = setup();
    fly(a); fly(b, -1200);
    sim.bossLeft = 0.01;
    sim.step();
    assert.ok(sim.boss && sim.bossLeft > ENDLESS.bossStay - 1);
    assert.strictEqual(ofType(sim, "boss")[0].data.state, "come");
    const { hp } = b;
    sim.hurt(b, a, 20, "guns");
    assert.strictEqual(b.hp, hp);
    a.lockId = bossId(1);
    sim.bossLeft = 0.01;
    sim.step();
    assert.strictEqual(sim.boss, null);
    assert.deepStrictEqual([ofType(sim, "boss").at(-1).data.state, a.lockId], ["away", ""]);
    assert.ok(b.protect > 2, "nobody is shot in the back");
    b.protect = 0;
    sim.hurt(b, a, 20, "guns");
    assert.ok(b.hp < hp, "and on it goes");
    assert.ok(sim.bossLeft > ENDLESS.bossEvery - 1);
  });
  it("nobody crashes into an airship that appears around them", () => {
    const { sim, a } = setup();
    sim.bossLeft = 0.01;
    sim.step();
    const { x, y, z } = sim.boss.at;
    assert.ok(!sim.hitsBoss(x, y, z, 4));
    run(sim, ENDLESS.bossGrace + 0.5);
    assert.ok(sim.hitsBoss(sim.boss.at.x, sim.boss.at.y, sim.boss.at.z, 4));
    assert.ok(a.alive);
  });
  it("bringing it down pays, and play goes on without results", () => {
    const { sim, a } = setup();
    sim.bossLeft = 0.01;
    sim.step();
    for (let i = 0; i <= CORE; i++) (sim as any).hitBoss(i, a, 1e6, "guns");
    assert.strictEqual(a.cash, CASH.bossPart * CORE + CASH.boss + CASH.bossFinal);
    run(sim, BOSS.ending + 0.2);
    assert.deepStrictEqual([sim.boss, sim.over, ofType(sim, "boss").at(-1).data.state], [null, false, "down"]);
    assert.ok((ofType(sim, "share")[0].data.damage as number) > 1000);
  });
  it("no mission asks for something that does not exist any more", () => {
    const all = [...WEEKLY, ...Array.from({ length: 24 }, (_, d) => [...dailyGoals(d), ...dailyGoals(d, [1, 1, 1])]).flat()];
    for (const g of all) assert.ok(!/round|rush|win /i.test(g.text) && !["rounds", "wins", "rush", "podium"].includes(g.stat), g.text);
    assert.strictEqual(DAILY_CASH.length, 7);
  });
});
