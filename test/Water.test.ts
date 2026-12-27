import assert from "node:assert";
import { createFlight, seaUnder } from "../src/shared/flight.js";
import { woundIn, packWounds, ZONE } from "../src/shared/damage.js";
import { mulberry32 } from "../src/shared/math.js";
import { TICK_RATE, WATER } from "../src/shared/tuning.js";
import { SkySim } from "../src/sim/world.js";

const SEA = { x: -1900, z: 1900 };
let seq = 0;
function jet(y: number, pitch: number, roll = 0) {
  const sim = new SkySim(0, mulberry32(2), 0);
  const p = sim.addPilot("a", "A");
  p.s = createFlight(SEA.x, y, SEA.z, 0.8, pitch);
  p.s.roll = roll;
  p.protect = 0;
  sim.events.length = 0;
  const fly = (s: number, over: object = {}) => {
    for (let i = 0; i < Math.round(s * TICK_RATE); i++) {
      if (p.alive) sim.pushInput("a", { seq: ++seq, aimYaw: p.s.yaw, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: sim.tick, ...over });
      sim.step();
    }
  };
  return { sim, p, fly };
}

describe("water", () => {
  it("is open sea where these tests fly", () => assert.ok(new SkySim(0, mulberry32(1), 0).map.heightAt(SEA.x, SEA.z) < 0));

  it("a shallow touch costs health and speed and throws the jet back up", () => {
    const { sim, p, fly } = jet(3.2, -0.06);
    const speed = p.s.speed;
    fly(0.3);
    assert.ok(p.alive && p.hp < p.maxHp && p.hp > p.maxHp - 30, `${p.hp}`);
    assert.ok(p.s.speed < speed && p.s.pitch > 0);
    assert.ok(sim.events.some((e) => e.type === "hurt" && e.data.weapon === "water"));
    const hp = p.hp;
    fly(1, { aimPitch: 0.2 });
    assert.strictEqual(p.hp, hp, "climbing away: no more of it");
  });

  it("a dive into it is a crash", () => {
    const { sim, p, fly } = jet(40, -0.6);
    fly(1.5, { aimPitch: -0.6 });
    assert.ok(!p.alive);
    const down = sim.events.find((e) => e.type === "down");
    assert.deepStrictEqual([down.data.weapon, down.data.end], ["crash", "crash"]);
  });

  it("whoever keeps scraping along is down within seconds", () => {
    const { p, fly } = jet(4, -0.05);
    fly(3, { aimPitch: -0.5 });
    assert.ok(!p.alive);
  });

  it("in a bank the lower wingtip touches first, and is what breaks", () => {
    const { p, fly } = jet(WATER.belly + 3, 0, 0.9); // rolled to the left
    assert.ok(seaUnder(p.s) > p.s.y);
    fly(0.1);
    assert.ok(p.hp < p.maxHp);
    assert.ok(woundIn(packWounds([...p.zones], p.maxHp - p.hp, p.maxHp, p.zone), ZONE.LEFT) > 0, `${p.zones}`);
  });

  it("low flying stays possible, and bots keep out of it", () => {
    const { p, fly } = jet(9, 0);
    fly(4);
    assert.strictEqual(p.hp, p.maxHp);
    let wet = 0, crashes = 0;
    for (let seed = 1; seed <= 3; seed++) {
      const sim = new SkySim(5, mulberry32(seed));
      sim.addPilot("idle", "Idle");
      for (let i = 0; i < TICK_RATE * 120; i++) {
        sim.step();
        for (const e of sim.events) {
          if (e.type === "hurt" && e.data.weapon === "water") wet++;
          if (e.type === "down" && e.data.weapon === "crash" && (e.data.y as number) < 14 && sim.map.heightAt(e.data.x, e.data.z) < 0) crashes++;
        }
        sim.events.length = 0;
      }
    }
    console.log(`      bots, 6 minutes: ${wet} touches, ${crashes} crashes into the sea`);
    assert.ok(crashes <= 2 && wet <= 12, `${wet} ${crashes}`);
  });
});
