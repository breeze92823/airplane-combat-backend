import assert from "node:assert";
import { lastZone, packWounds, woundIn, ZONE, zoneOf } from "../src/shared/damage.js";
import { HEALTH } from "../src/shared/tuning.js";
import { SkySim } from "../src/sim/world.js";

describe("damage by zone", () => {
  const level = { x: 0, y: 500, z: 0, yaw: 0, pitch: 0, roll: 0 }; // nose to -z
  it("lands where it came from", () => {
    for (let luck = 0; luck < 1; luck += 0.05) {
      assert.strictEqual(zoneOf(level, { x: 300, y: 500, z: 0 }, luck), ZONE.RIGHT);
      assert.strictEqual(zoneOf(level, { x: -300, y: 500, z: 0 }, luck), ZONE.LEFT);
      assert.notStrictEqual(zoneOf(level, { x: 0, y: 500, z: 300 }, luck), ZONE.NOSE);
      assert.notStrictEqual(zoneOf(level, { x: 0, y: 500, z: -300 }, luck), ZONE.TAIL);
      assert.ok([0, 1, 2, 3].includes(zoneOf(level, null, luck)));
    }
  });
  it("is packed into a small number and shrinks with repairs", () => {
    const zones = [45, 0, 10, 0];
    const code = packWounds(zones, 55, 100, ZONE.TAIL);
    assert.deepStrictEqual([0, 1, 2, 3].map((z) => woundIn(code, z)), [3, 0, 1, 0]);
    assert.strictEqual(lastZone(code), ZONE.TAIL);
    assert.ok(code < 65536);
    assert.strictEqual(woundIn(packWounds(zones, 27.5, 100, 0), 0), 2);
    assert.strictEqual(packWounds(zones, 0, 100, 0), 0);
    assert.deepStrictEqual(zones, [0, 0, 0, 0]);
  });
  it("a missile breaks one part, and time heals it", () => {
    const sim = new SkySim(0, () => 0.5, 0);
    const a = sim.addPilot("a", "A"), b = sim.addPilot("b", "B");
    for (const p of [a, b]) Object.assign(p, { protect: 0, novice: 0, alive: true });
    Object.assign(b.s, { ...level, x: -1400, z: 1400, ground: 0 });
    sim.hurt(b, a, 45, "missile", { x: b.s.x + 60, y: 500, z: b.s.z });
    const code = () => packWounds(b.zones, b.maxHp - b.hp, b.maxHp, b.zone);
    assert.strictEqual(woundIn(code(), ZONE.RIGHT), 3);
    assert.strictEqual(b.zones.reduce((x, y) => x + y), 45);
    b.hp = Math.min(b.maxHp, b.hp + HEALTH.regen * 6);
    assert.strictEqual(code() & 255, 0);
  });
});
