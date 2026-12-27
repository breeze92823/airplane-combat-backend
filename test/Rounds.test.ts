import assert from "assert";

import { CASH, HOLD, PROTECT, RESPAWN, ROUND, SCORE, TICK_RATE } from "../src/shared/tuning.js";
import { createFlight } from "../src/shared/flight.js";
import { mulberry32 } from "../src/shared/math.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const seconds = (n: number) => Math.round(n * TICK_RATE);
const ofType = (sim: SkySim, type: string) => sim.events.filter((e) => e.type === type);
const run = (sim: SkySim, s: number) => { for (let i = 0; i < seconds(s); i++) sim.step(); };
function setup() {
  const sim = new SkySim(0, mulberry32(4), 0);
  sim.rounds = true;
  const a = sim.addPilot("a", "A", { manual: true });
  const b = sim.addPilot("b", "B", { manual: true });
  return { sim, a, b };
}
const fly = (p: Pilot, x = -1400) => { p.s = createFlight(x, 500, 1400, 0, 0); p.protect = 0; };

describe("rounds", () => {
  it("end with results, pay who flew, and start again with a clean sheet in the same room", () => {
    const { sim, a, b } = setup();
    a.flown = b.flown = ROUND.minFlown;
    b.flown -= 1;
    sim.takeDown(b, a, "guns");
    run(sim, ROUND.play + 0.1);
    assert.ok(sim.over);
    assert.strictEqual(a.cash, CASH.takedown + CASH.round + CASH.win);
    assert.strictEqual(b.cash, 0, "idle pilots earn nothing");
    const rows: any = ofType(sim, "results")[0].data.rows;
    assert.deepStrictEqual(rows.map((r: any) => [r.id, r.score]), [["a", 100], ["b", 0]]);
    assert.deepStrictEqual(ofType(sim, "earned").map((e) => [e.to, e.data.cash, e.data.idle]), [["a", 550, false], ["b", 0, true]]);
    // Nothing counts while the results show, and nobody gets hurt.
    fly(a); fly(b);
    b.alive = true;
    sim.hurt(b, a, 50, "guns");
    assert.ok(b.hp >= 0 && a.score === 100);
    sim.takeDown(b, a, "guns");
    assert.deepStrictEqual([a.score, a.cash], [100, 550]);
    run(sim, ROUND.results + 0.1);
    assert.deepStrictEqual([sim.over, sim.round, a.score, a.kills, b.deaths, a.cash], [false, 2, 0, 0, 0, 550]);
    assert.ok(a.alive && b.alive && a.s.ground && b.s.ground);
  });

  it("nobody wins with no points", () => {
    const { sim, a } = setup();
    a.flown = ROUND.minFlown;
    run(sim, ROUND.play + 0.1);
    assert.strictEqual(a.cash, CASH.round);
  });

  it("Final Rush doubles the score, not the money", () => {
    const { sim, a, b } = setup();
    sim.left = ROUND.rush - 1;
    sim.takeDown(b, a, "guns");
    assert.deepStrictEqual([a.score, a.cash], [SCORE.takedown * 2, CASH.takedown]);
  });

  it("a player comes back when they ask to, not before the wait is over", () => {
    const { sim, a, b } = setup();
    sim.takeDown(b, a, "guns");
    sim.askRespawn("b");
    run(sim, RESPAWN.delay - 0.2);
    assert.ok(!b.alive);
    run(sim, 0.4);
    assert.ok(b.alive);
    sim.takeDown(b, a, "guns");
    run(sim, 10);
    assert.ok(!b.alive, "not by itself");
    sim.askRespawn("b");
    sim.step();
    assert.ok(b.alive);
  });

  it("people cannot hurt a newcomer until the newcomer hurts a person", () => {
    const { sim, a, b } = setup();
    fly(a); fly(b, -1200);
    sim.welcome("b");
    const { hp } = b;
    sim.hurt(b, a, 20, "guns");
    assert.strictEqual(b.hp, hp);
    sim.hurt(a, b, 5, "guns");
    sim.hurt(b, a, 20, "guns");
    assert.strictEqual(b.hp, hp - 20);
  });

  it("a reset is no way out of a lost fight", () => {
    const { sim, a, b } = setup();
    fly(a); fly(b, -1200);
    sim.reset("b");
    assert.deepStrictEqual([b.s.ground > 0, a.score, b.deaths], [true, 0, 0]);
    fly(b, -1200);
    sim.hurt(b, a, 10, "guns");
    sim.reset("b");
    assert.deepStrictEqual([b.alive, b.s.ground > 0, a.kills, b.deaths], [true, true, 1, 1]);
  });

  it("holds a player during an ad, but not in the middle of a fight, and not for ever", () => {
    const { sim, a, b } = setup();
    fly(a); fly(b, -1200);
    sim.hurt(b, a, 10, "guns");
    sim.hold("b", true);
    run(sim, HOLD.quiet - 0.5);
    assert.strictEqual(b.holding, 0);
    run(sim, 1);
    assert.ok(b.holding > 0);
    const { hp } = b;
    sim.hurt(b, a, 10, "guns");
    assert.ok(b.hp >= hp && b.alive);
    const { flown } = b;
    run(sim, 5);
    assert.strictEqual(b.flown, flown, "held time is not playing");
    sim.hold("b", false);
    assert.deepStrictEqual([b.holding, b.protect], [0, PROTECT.spawn]);
    sim.hold("a", true);
    run(sim, HOLD.max + HOLD.quiet + 1);
    assert.deepStrictEqual([a.holding, a.holdAsked], [0, false]);
  });
});
