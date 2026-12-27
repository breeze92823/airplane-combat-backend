import assert from "assert";

import { applyKnobs, KNOBS, knobValues, onKnobsChange } from "../src/events.js";
import { bossAt, BOSS, isBossRound } from "../src/shared/boss.js";
import { createFlight, stepFlight } from "../src/shared/flight.js";
import { getMap, MAP_COUNT, mapOfRound, ROTATION } from "../src/shared/maps.js";
import { mulberry32 } from "../src/shared/math.js";
import { SHIP_KINDS, shipAt } from "../src/shared/ships.js";
import { AA, BASE, BTN, GROUND, JET_RADIUS, ROUND, TICK_RATE } from "../src/shared/tuning.js";
import { SkySim } from "../src/sim/world.js";

const idle = { seq: 0, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: 0 };
// One map per run of this file when MAP is set, so the slow part can go side by side.
const wanted = process.env.MAP ? [Number(process.env.MAP)] : [0, 1, 2, 3];

describe("maps", () => {
  it("only Coral Isles is played for now, boss rounds too", () => {
    assert.strictEqual(MAP_COUNT, 4);
    assert.deepStrictEqual([1, 2, 3, 4, 5, 10].map((no) => getMap(mapOfRound(no)).id), Array(6).fill("coral-isles"));
  });
  for (const i of wanted) {
    describe(getMap(i).name, () => {
      const map = getMap(i);
      it("has the same bases as the flight code expects", () => {
        assert.deepStrictEqual(map.bases, getMap(0).bases);
        assert.strictEqual(map.clouds.length, 15);
      });
      it("can be left from every base, hands off", () => {
        for (const b of map.bases) {
          const s = createFlight(b.park.x, BASE.parkY, b.park.z, b.yaw, 0, GROUND.PARKED, b.index);
          for (let t = 0; t < TICK_RATE * 9; t++) {
            stepFlight(s, { ...idle, aimYaw: b.yaw, aimPitch: 0.12, buttons: t ? 0 : BTN.LAUNCH });
            assert.ok(s.ground || !map.hits(s.x, s.y, s.z, JET_RADIUS), `base ${b.index} after ${(t / TICK_RATE).toFixed(1)} s`);
          }
          for (let a = 0; a < 6.28; a += 0.3) assert.ok(map.heightAt(b.x + Math.cos(a) * AA.range * 0.8, b.z + Math.sin(a) * AA.range * 0.8) < 0, "land beside a base");
        }
      });
      it("has stunt routes that can be flown", () => {
        assert.ok(map.routes.length >= 3);
        for (const r of map.routes) for (const g of r.gates) {
          for (const along of [-60, -30, 0, 30, 60]) {
            for (const [side, up] of [[0, 0], [g.r * 0.4, 0], [-g.r * 0.4, 0], [0, g.r * 0.4]]) {
              const x = g.x + Math.cos(g.yaw) * side + Math.sin(g.yaw) * along, z = g.z - Math.sin(g.yaw) * side + Math.cos(g.yaw) * along;
              assert.ok(!map.hits(x, g.y + up, z, JET_RADIUS), `${r.id} at ${along} ${side.toFixed(0)} ${up.toFixed(0)}`);
            }
          }
        }
      });
      it("leaves room for the ships and the airship", () => {
        const at = { x: 0, z: 0, yaw: 0 };
        for (const s of map.ships) for (let t = 0; t < 900; t += 6) {
          shipAt(s, t, at);
          const reach = SHIP_KINDS[s.kind as keyof typeof SHIP_KINDS].reach;
          for (let a = 0; a < 6.28; a += 0.8) assert.ok(map.heightAt(at.x + Math.cos(a) * reach, at.z + Math.sin(a) * reach) < -1, `${s.kind} at ${t}`);
          assert.ok(!map.hits(at.x, 6, at.z, 5), `${s.kind} runs into something`);
        }
        const boss = { x: 0, y: 0, z: 0, yaw: 0 };
        for (let t = 0; t < 300; t += 2) {
          bossAt(t, boss);
          for (let k = -1; k <= 1; k += 0.5) assert.ok(!map.hits(boss.x + Math.sin(boss.yaw) * BOSS.hull.z * k, boss.y - 60, boss.z + Math.cos(boss.yaw) * BOSS.hull.z * k, 40), `airship at ${t}`);
        }
      });
      it("has things to shoot, in the open", () => {
        assert.ok(map.targets.length >= 14 && map.targets.length <= 32, `${map.targets.length}`);
        for (const t of map.targets) if (t.kind !== "tank") assert.ok(!map.hits(t.x, Math.max(t.y, 6), t.z, 3), `${t.kind} ${t.index}`);
      });
      it("bots fight there without piling into it", () => {
        const sim = new SkySim(5, mulberry32(8 + i));
        sim.useMap(i);
        const me = sim.addPilot("idle", "Idle");
        for (const p of sim.pilots.values()) if (p !== me) sim.spawn(p);
        const downs: Record<string, number> = {};
        for (let t = 0; t < TICK_RATE * 150; t++) {
          sim.step();
          for (const e of sim.events) if (e.type === "down") downs[e.data.weapon as string] = (downs[e.data.weapon as string] ?? 0) + 1;
          sim.events.length = 0;
        }
        console.log(`        ${JSON.stringify(downs)}`);
        assert.ok((downs.guns ?? 0) + (downs.missile ?? 0) >= 3, "they fight");
        assert.ok((downs.crash ?? 0) <= 9, "they fly well enough");
      });
    });
  }
  it("a new round brings its map, its targets, and everybody to their base", () => {
    const sim = new SkySim(0, mulberry32(2), 0);
    sim.rounds = true;
    const a = sim.addPilot("a", "A", { manual: true });
    sim.left = 0; sim.step();
    assert.strictEqual(sim.map, getMap(0));
    ROTATION.push(1); // as if two were played
    sim.left = 0; sim.step();
    ROTATION.pop();
    assert.strictEqual(sim.map, getMap(1));
    assert.strictEqual(sim.targets.length, getMap(1).targets.length);
    assert.ok(a.s.ground && sim.left > ROUND.play - 1);
  });
});

describe("event settings", () => {
  afterEach(() => applyKnobs({}));
  it("lets only declared values through, inside their ranges", () => {
    let told = 0;
    const off = onKnobsChange(() => told++);
    applyKnobs({ coinsMultiplier: 99, moveSpeed: -4, weather: "acid", skyColor: "red; }", timeOfDay: "night", lightTint: "#FF8800", hack: 1, gravity: NaN });
    const v = knobValues();
    assert.deepStrictEqual([v.coinsMultiplier, v.moveSpeed, v.weather, v.skyColor, v.timeOfDay, v.lightTint, v.hack, v.gravity], [3, 0.8, "none", "", "night", "#FF8800", undefined, 1]);
    applyKnobs({ ...v });
    assert.strictEqual(told, 1, "the same values are no change");
    off();
    applyKnobs(null);
    assert.strictEqual(told, 1);
    assert.strictEqual(new Set(KNOBS.map((k) => k.key)).size, KNOBS.length);
  });
  it("every knob works at both ends", () => {
    for (const end of ["min", "max"] as const) {
      const sim = new SkySim(3, mulberry32(3));
      const at = (key: string) => KNOBS.find((k) => k.key === key)[end];
      Object.assign(sim.knobs, { moveSpeed: at("moveSpeed"), missileReload: at("missileReload"), bossChance: at("bossChance") });
      const p = sim.addPilot("a", "A");
      Object.assign(p.s, createFlight(0, 700, 1500, 0, 0), { kMove: p.s.kMove });
      for (let t = 0; t < 90; t++) sim.step();
      assert.ok(Math.abs(p.s.speed - 120 * at("moveSpeed")) < 12, `${end}: ${p.s.speed}`);
    }
    assert.deepStrictEqual([1, 2, 3].map((k) => [2, 3, 4, 5, 6].filter((no) => isBossRound(no, k))), [[5], [3, 6], [2, 4, 6]]);
  });
});
