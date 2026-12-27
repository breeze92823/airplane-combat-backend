import assert from "node:assert";
import { BREAKS, BROKEN, SMASH } from "../src/shared/breakables.js";
import { createFlight } from "../src/shared/flight.js";
import { getMap, MAP_COUNT } from "../src/shared/maps.js";
import { mulberry32, pitchOf, yawOf } from "../src/shared/math.js";
import { BTN, GUN, TICK_RATE } from "../src/shared/tuning.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const seconds = (n: number) => Math.round(n * TICK_RATE);
const arena = (players = ["a"]) => {
  const sim = new SkySim(0, mulberry32(3), 0);
  const all = players.map((id) => sim.addPilot(id, id));
  // Out of the way until a test places them.
  all.forEach((p, i) => { place(sim, p, -1900 + i * 60, 900, 1900, 0); });
  sim.events.length = 0;
  return { sim, all };
};
function place(sim: SkySim, p: Pilot, x: number, y: number, z: number, yaw: number, pitch = 0) {
  p.s = createFlight(x, y, z, yaw, pitch);
  p.protect = p.novice = 0;
  p.histFrom = sim.tick;
}
const items = (sim: SkySim, kind: string) => sim.map.breakables.filter((b: any) => b.kind === kind);
const run = (sim: SkySim, s: number, keep = (p: Pilot) => {}) => {
  const seen: any[] = [];
  for (let i = 0; i < seconds(s); i++) {
    for (const p of sim.pilots.values()) keep(p);
    sim.step();
    seen.push(...sim.events.splice(0));
  }
  return seen;
};
const hover = (p: Pilot) => { if (p.alive) Object.assign(p.s, { x: -1900, y: 900, z: 1900 }); };

describe("destruction", () => {
  it("guns break a house, pay a little, and it is whole again later", () => {
    const { sim, all: [a] } = arena();
    // One nothing else stands in front of.
    const free = items(sim, "house").find((h: any) => {
      const from = { x: h.x + 120, y: h.y + 90, z: h.z }, to = { x: h.x, y: h.y + 3, z: h.z }, n = Math.hypot(120, 87);
      const hit = sim.map.ray(from, { x: (to.x - from.x) / n, y: (to.y - from.y) / n, z: 0 }, 400, 0, sim.gone, { t: 0, item: -1, what: "" });
      return hit.item === h.index;
    });
    assert.ok(free);
    let shots = 0;
    while (sim.gone[free.index] !== BROKEN && shots < 40) {
      const from = { x: free.x + 120, y: free.y + 90, z: free.z };
      const yaw = yawOf(-120, 0), pitch = pitchOf(-120, -87, 0);
      place(sim, a, from.x, from.y, from.z, yaw, pitch);
      (sim as any).fireGuns(a, { aimYaw: yaw, aimPitch: pitch, view: 0, buttons: BTN.FIRE });
      shots++;
    }
    assert.ok(shots < 12, `${shots} shots`);
    assert.ok(sim.events.some((e) => e.type === "hit" && e.data.item === free.index));
    sim.events.length = 0;
    assert.deepStrictEqual([a.cash, a.score], [BREAKS.house.cash, BREAKS.house.points]);
    const later = run(sim, BREAKS.house.back + 1, hover);
    assert.strictEqual(sim.gone[free.index], 0);
    assert.deepStrictEqual(later.filter((e) => e.type === "break" || e.type === "down").map((e) => [e.type, e.data]), []);
  });

  it("does not rebuild around a jet", () => {
    const { sim, all: [a] } = arena();
    const t = items(sim, "turbine")[0];
    sim.hitItem(t.index, 999, a, 0);
    const near = (p: Pilot) => Object.assign(p.s, { x: t.x + 30, y: t.y + 60, z: t.z });
    run(sim, BREAKS.turbine.back + 2, near);
    assert.strictEqual(sim.gone[t.index], BROKEN);
    run(sim, 2, hover);
    assert.strictEqual(sim.gone[t.index], 0);
  });

  it("walls stop bullets, broken ones do not, and tower cores always do", () => {
    const { sim, all: [a, b] } = arena(["a", "b"]);
    const w = items(sim, "lighthouse")[0];
    const y = w.y + 25;
    const shoot = () => {
      place(sim, a, w.x + 60, y, w.z, yawOf(-1, 0));
      place(sim, b, w.x - 60, y, w.z, 0);
      b.hp = 100;
      for (let i = 0; i < 40; i++) (sim as any).fireGuns(a, { aimYaw: yawOf(-1, 0), aimPitch: 0, view: 0, buttons: BTN.FIRE });
      return 100 - b.hp;
    };
    const before = sim.breaks[w.index].health;
    sim.breaks[w.index].health = 1e6;
    assert.strictEqual(shoot(), 0);
    assert.ok(sim.breaks[w.index].health < 1e6);
    sim.breaks[w.index].health = before;
    sim.gone[w.index] = BROKEN;
    assert.ok(shoot() > 0);
    const city = getMap(3), gone = new Uint8Array(city.breakables.length).fill(BROKEN);
    const t = city.breakables.find((o: any) => o.kind === "tower");
    assert.ok(city.hits(t.x, t.y + 30, t.z, 4, 0, gone));
    assert.ok(!sim.map.hits(w.x, y, w.z, 4, 0, sim.gone));
  });

  it("a missile hurts scenery and targets around it, never jets", () => {
    const { sim, all: [a, b] } = arena(["a", "b"]);
    const tank = sim.map.targets.find((t: any) => t.kind === "tank");
    place(sim, b, tank.x, tank.y + 5, tank.z, 0);
    sim.blast(tank, SMASH.reach, SMASH.missile, a);
    assert.ok(sim.targets[tank.index].health <= 0);
    assert.strictEqual(b.hp, 100);
  });

  it("one tank brings down the harbour, on every map that has one", () => {
    for (let m = 0; m < MAP_COUNT; m++) {
      const { sim, all: [a] } = arena();
      sim.useMap(m);
      const at = sim.map.places.findIndex((p: any) => p.kind === "harbour");
      const h = sim.map.places[at];
      const tank = sim.map.targets.find((t: any) => t.kind === "tank" && Math.hypot(t.x - h.x, t.z - h.z) < 70);
      (sim as any).hitTarget(tank.index, a, 999);
      const events = run(sim, 9, hover);
      const parts = sim.map.breakables.filter((b: any) => b.place === at);
      assert.strictEqual(parts.length, 7);
      const left = parts.filter((b: any) => sim.gone[b.index] !== BROKEN).map((b: any) => b.kind);
      assert.deepStrictEqual(left, [], `map ${m}`);
      const order = events.filter((e) => e.type === "break");
      assert.ok(order.every((e) => e.data.by === "a"));
      assert.ok(events.filter((e) => e.type === "smash").at(-1).data.n >= 7, "one long combo");
      assert.ok(a.cash < 80, `$${a.cash}`);
    }
  });

  it("a falling crane takes down who is under it, for whoever felled it", () => {
    const { sim, all: [a, b] } = arena(["a", "b"]);
    const c = items(sim, "crane")[0];
    sim.hitItem(c.index, 999, a, 1);
    // Where its end comes past half way down.
    const events = run(sim, 1.7, (p) => {
      if (p === a) return hover(p);
      Object.assign(p.s, { x: c.x - Math.sin(1) * c.top * 0.7, y: c.y + c.top * 0.7, z: c.z - Math.cos(1) * c.top * 0.7, ground: 0 });
      p.protect = 0;
    });
    const down = events.find((e) => e.type === "down");
    assert.ok(down);
    assert.deepStrictEqual([down.data.id, down.data.by, down.data.weapon], ["b", "a", "debris"]);
  });

  it("combos raise the points up to five times, and farming pays next to nothing", () => {
    const { sim, all: [a] } = arena();
    const h = items(sim, "house");
    for (let i = 0; i < 8; i++) sim.hitItem(h[i].index, 99, a, 0);
    const got = sim.events.filter((e) => e.type === "smash").map((e) => e.data.points);
    assert.deepStrictEqual(got, [1, 2, 3, 4, 5, 5, 5, 5].map((k) => k * BREAKS.house.points));
    a.cash = 0;
    for (let round = 0; round < 6; round++) for (const b of sim.map.breakables) { sim.gone[b.index] = 0; sim.breaks[b.index].health = 1; sim.hitItem(b.index, 99, a, 0); }
    const most = a.cash;
    assert.ok(most < 60 * 30, `$${most}`); // 750 things: less than that many takedowns' worth of time
    // The most destruction gets a prize when the airship leaves.
    sim.events.length = 0;
    (sim as any).demolisher();
    assert.ok(sim.events.some((e) => e.type === "demolisher" && e.data.id === "a"));
    assert.strictEqual(a.smashed, 0);
  });

  it("nobody loses points or safety: parked jets are never hit by what falls", () => {
    const { sim, all: [a] } = arena();
    const n = sim.map.breakables.length;
    a.s.ground = 1;
    for (let i = 0; i < n; i++) sim.hitItem(i, 1e5, undefined, i);
    const t0 = performance.now();
    const events = run(sim, 6);
    assert.ok(!events.some((e) => e.type === "down"));
    assert.ok((performance.now() - t0) / seconds(6) < 5, "a step stays cheap with everything broken");
    void GUN;
  });
});
