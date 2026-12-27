import assert from "node:assert";
import { SkySim } from "../src/sim/world.js";
import { ENDINGS } from "../src/shared/wreck.js";

describe("wrecks", () => {
  const arena = () => {
    const sim = new SkySim(0, () => 0.5, 0);
    const a = sim.addPilot("a", "A"), b = sim.addPilot("b", "B");
    for (const p of [a, b]) Object.assign(p, { protect: 0, novice: 0, alive: true });
    Object.assign(a.s, { x: 0, y: 500, z: 0, ground: 0 });
    Object.assign(b.s, { x: 0, y: 500, z: -300, ground: 0, yaw: 0 });
    return { sim, a, b };
  };
  const down = (sim: SkySim) => sim.events.find((e) => e.type === "down").data;

  it("tells everybody how the jet goes down, and where it was hit", () => {
    const { sim, a, b } = arena();
    a.s.x = 400;
    a.s.z = -300;
    sim.hurt(b, a, 500, "guns");
    const d = down(sim);
    assert.ok(ENDINGS.includes(d.end as string));
    assert.strictEqual(d.side, 1); // from its right
    for (const k of ["yaw", "pitch", "roll", "speed", "seed"]) assert.ok(Number.isFinite(d[k]), k);
  });
  it("takes a missile's own direction, not its owner's", () => {
    const { sim, a, b } = arena();
    a.s.x = 400;
    a.s.z = -300;
    sim.hurt(b, a, 500, "missile", { x: -50, y: 500, z: -300 });
    assert.strictEqual(down(sim).side, -1);
  });
  it("leaves crashes without an attacker working", () => {
    const { sim, b } = arena();
    sim.takeDown(b, undefined, "crash");
    assert.strictEqual(down(sim).end, "crash");
  });
});
