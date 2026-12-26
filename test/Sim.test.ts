import assert from "assert";

import { BTN, GUN, HEALTH, MISSILE, SCORE, TICK_RATE } from "../src/shared/tuning.js";
import { createFlight } from "../src/shared/flight.js";
import { mulberry32 } from "../src/shared/math.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const seconds = (n: number) => Math.round(n * TICK_RATE);

// Two humans, no bots, placed by hand over open water.
function duel(gap = 300) {
  const sim = new SkySim(0, mulberry32(5));
  const a = sim.addPilot("a", "A");
  const b = sim.addPilot("b", "B");
  place(sim, a, -1400, 400, 1400, -Math.PI / 4 - Math.PI / 2);
  place(sim, b, -1400 + gap * Math.SQRT1_2, 400, 1400 + gap * Math.SQRT1_2, -Math.PI / 4 - Math.PI / 2);
  sim.events.length = 0;
  return { sim, a, b };
}
function place(sim: SkySim, p: Pilot, x: number, y: number, z: number, yaw: number) {
  p.s = createFlight(x, y, z, yaw, 0);
  p.protect = 0;
  p.histFrom = sim.tick;
}
let seq = 0;
function send(sim: SkySim, p: Pilot, over: object = {}) {
  return sim.pushInput(p.id, { seq: ++seq, aimYaw: p.s.yaw, aimPitch: 0, throttle: 0, roll: 0, buttons: 0, view: sim.tick, ...over });
}
const ofType = (sim: SkySim, type: string) => sim.events.filter((e) => e.type === type);

describe("guns", () => {
  it("take 3 to 5 s of good aim to down a jet at a normal fighting distance", () => {
    const times: number[] = [];
    for (let run = 0; run < 40; run++) {
      const sim = new SkySim(0, mulberry32(run + 1));
      const a = sim.addPilot("a", "A");
      const b = sim.addPilot("b", "B");
      place(sim, a, -1500, 400, 0, 0);
      place(sim, b, -1500, 400, -330, 0);
      let t = 0;
      while (b.alive && t < 600) {
        // Hold the distance: both fly the same way at cruise. Pause before overheating.
        send(sim, a, { buttons: a.s.heat < 0.95 && !a.s.hot ? BTN.FIRE : 0 });
        send(sim, b);
        if (a.s.z < -1200) { a.s.z += 1000; b.s.z += 1000; a.histFrom = b.histFrom = sim.tick; }
        sim.step();
        t++;
      }
      times.push(t / TICK_RATE);
    }
    const mean = times.reduce((x, y) => x + y) / times.length;
    console.log(`      mean time to destroy at 330 m: ${mean.toFixed(2)} s`);
    assert.ok(mean > 3 && mean < 5, `mean ${mean}`);
  });

  it("never fire faster than 10 shots a second, however many inputs are sent", () => {
    const { sim, a, b } = duel(200);
    b.hp = 1e9;
    let shots = 0;
    const hurt = (sim as any).fireGuns.bind(sim);
    (sim as any).fireGuns = (...x: unknown[]) => { shots++; hurt(...x); };
    for (let t = 0; t < seconds(2); t++) {
      for (let i = 0; i < 5; i++) send(sim, a, { buttons: BTN.FIRE });
      sim.step();
    }
    assert.ok(shots <= 25, `${shots} shots in 2 s`);
  });

  it("do nothing beyond their range, behind the shooter or to a protected jet", () => {
    for (const [gap, protect] of [[GUN.range + 60, 0], [-200, 0], [200, 99]]) {
      const { sim, a, b } = duel(gap);
      b.protect = protect;
      for (let t = 0; t < seconds(2); t++) { send(sim, a, { buttons: BTN.FIRE }); send(sim, b); sim.step(); }
      assert.strictEqual(b.hp, HEALTH.max, `gap ${gap}`);
    }
  });

  it("firing ends the shooter's own spawn protection", () => {
    const { sim, a } = duel();
    a.protect = 3;
    send(sim, a, { buttons: BTN.FIRE });
    sim.step();
    assert.strictEqual(a.protect, 0);
  });
});

describe("latency rewind", () => {
  function crossing(view: (sim: SkySim) => number) {
    const sim = new SkySim(0, () => 0.25); // gauss() = 0: no spread
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    place(sim, a, -1500, 400, 0, 0);
    place(sim, b, -1500, 400, -400, 0);
    a.histFrom = b.histFrom = -100;
    // b flies sideways, fast; a shoots where b was.
    for (let i = 0; i < 12; i++) {
      sim.tick++;
      b.s.x = -1500 - (12 - i) * -25;
      (sim as any).record(a);
      (sim as any).record(b);
    }
    const target = sim.positionAt(b, sim.tick - 6);
    const yaw = Math.atan2(-(target.x + 1500), 400);
    send(sim, a, { aimYaw: yaw, buttons: BTN.FIRE, view: view(sim) });
    a.s.yaw = yaw;
    (sim as any).consume(a);
    return b.hp;
  }
  it("hits what the shooter saw", () => assert.strictEqual(crossing((s) => s.tick - 6), HEALTH.max - GUN.damage));
  it("misses when the shooter was not looking at that moment", () => assert.strictEqual(crossing((s) => s.tick), HEALTH.max));
  it("ignores claims to see further back than the cap", () => {
    const { sim, a, b } = duel();
    for (let i = 0; i < 40; i++) { send(sim, a); send(sim, b); sim.step(); }
    const seen: number[] = [];
    const at = sim.positionAt.bind(sim);
    sim.positionAt = (p, t) => { seen.push(sim.tick - t); return at(p, t); };
    for (const view of [-1e9, 0, 1e9]) { send(sim, a, { view, buttons: BTN.FIRE }); a.s.shotWait = 0; sim.step(); }
    assert.ok(seen.length >= 3 && seen.every((d) => d >= 0 && d <= 9), seen.join());
  });
});

describe("missiles and flares", () => {
  it("need a full lock, hit for 45, and never kill a healthy jet", () => {
    const { sim, a, b } = duel(400);
    send(sim, a, { buttons: BTN.MISSILE });
    sim.step();
    assert.strictEqual(sim.missiles.size, 0, "no lock yet");
    for (let t = 0; t < seconds(MISSILE.lockTime) + 2; t++) { send(sim, a); send(sim, b); sim.step(); }
    assert.strictEqual(a.lockId, "b");
    send(sim, a, { buttons: BTN.MISSILE });
    sim.step();
    assert.strictEqual(sim.missiles.size, 1);
    assert.strictEqual(a.missiles, 1);
    for (let t = 0; t < seconds(4) && sim.missiles.size; t++) { send(sim, a); send(sim, b); sim.step(); }
    assert.ok(b.alive);
    assert.strictEqual(Math.round(b.hp), HEALTH.max - MISSILE.damage);
  });

  it("holding the button fires once, and each missile takes 8 s to come back", () => {
    const { sim, a, b } = duel(400);
    for (let t = 0; t < seconds(4); t++) { b.hp = 100; send(sim, a, { buttons: BTN.MISSILE }); send(sim, b); sim.step(); }
    assert.strictEqual(a.missiles, 2, "pressed before the lock: nothing fired");
    send(sim, a); sim.step();
    send(sim, a, { buttons: BTN.MISSILE }); sim.step();
    assert.strictEqual(a.missiles, 1);
    for (let t = 0; t < seconds(MISSILE.reload) + 1; t++) { b.hp = 100; send(sim, a); sim.step(); }
    assert.strictEqual(a.missiles, 2);
  });

  it("flares shake off the missile and every lock, then need 12 s", () => {
    const { sim, a, b } = duel(600);
    for (let t = 0; t < seconds(1.5); t++) { send(sim, a); send(sim, b); sim.step(); }
    send(sim, a, { buttons: BTN.MISSILE }); send(sim, b); sim.step();
    const m = [...sim.missiles.values()][0];
    assert.strictEqual(m.target, "b");
    send(sim, b, { buttons: BTN.FLARE }); send(sim, a); sim.step();
    assert.strictEqual(m.target, "");
    assert.strictEqual(a.lockId, "");
    assert.ok(b.flareIn > 11.8);
    send(sim, b); sim.step();
    send(sim, b, { buttons: BTN.FLARE }); sim.step();
    assert.strictEqual(ofType(sim, "flare").length, 1);
    for (let t = 0; t < seconds(7); t++) { send(sim, a); send(sim, b); sim.step(); }
    assert.strictEqual(b.hp, HEALTH.max);
  });

  it("clouds and land block a lock", () => {
    const sim = new SkySim(0, mulberry32(1));
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    const c = sim.map.clouds[0];
    place(sim, a, c.x, c.y, c.z + 300, 0);
    place(sim, b, c.x, c.y, c.z - 300, 0);
    assert.ok(!sim.canLock(a, b, { x: 0, y: 0, z: -1 }));
    place(sim, a, 0, 200, 700, 0);
    place(sim, b, 0, 200, -150, 0);
    assert.ok(!sim.canLock(a, b, { x: 0, y: 0, z: -1 }));
  });
});

describe("takedowns and score", () => {
  it("pays the takedown, assists, payback and bounty", () => {
    const { sim, a, b } = duel();
    const c = sim.addPilot("c", "C");
    c.protect = 0;
    sim.hurt(b, c, 30, "guns");
    sim.hurt(b, a, 70, "guns");
    assert.deepStrictEqual([a.score, c.score, a.kills, b.deaths], [SCORE.takedown, SCORE.assist, 1, 1]);
    assert.strictEqual(b.nemesis, "a");
    sim.spawn(b, false);
    b.protect = 0;
    a.streak = 5;
    sim.hurt(a, b, 100, "guns");
    assert.strictEqual(b.score, SCORE.takedown + SCORE.payback + SCORE.bounty);
    assert.strictEqual(a.streak, 0);
  });

  it("a crash soon after being hit belongs to the attacker, a lone one to nobody", () => {
    for (const hurt of [true, false]) {
      const { sim, a, b } = duel();
      if (hurt) sim.hurt(b, a, 10, "guns");
      place(sim, b, 0, 60, 0, 0); // inside the volcano
      send(sim, b);
      sim.step();
      assert.ok(!b.alive);
      assert.strictEqual(a.kills, hurt ? 1 : 0);
    }
  });

  it("respawns after 3 s, protected, with a kinder spawn after two deaths in a row", () => {
    const { sim, a, b } = duel();
    for (const want of [3, 5]) {
      b.protect = 0;
      sim.hurt(b, a, 100, "guns");
      for (let t = 0; t < seconds(3) + 2 && !b.alive; t++) sim.step();
      assert.ok(b.alive && b.protect > want - 0.2 && b.protect <= want);
      assert.strictEqual(b.hp, HEALTH.max);
    }
  });

  it("repairs 8 hp/s after 6 s without damage", () => {
    const { sim, a, b } = duel();
    sim.hurt(b, a, 50, "guns");
    for (let t = 0; t < seconds(6) - 2; t++) { send(sim, b); sim.step(); }
    assert.strictEqual(b.hp, 50);
    for (let t = 0; t < seconds(2) + 2; t++) { send(sim, b); sim.step(); }
    assert.ok(Math.abs(b.hp - 66) < 1.5, String(b.hp));
  });

  it("pays each stunt route once per pass", () => {
    const { sim, a } = duel();
    place(sim, a, -960, 38, 420, 0);
    for (let t = 0; t < seconds(6); t++) { send(sim, a, { aimYaw: 0, aimPitch: 0 }); sim.step(); }
    assert.ok(a.alive);
    assert.deepStrictEqual(ofType(sim, "bonus").filter((e) => e.data.kind === "stunt").map((e) => e.data.name), ["Triple Arch"]);
  });
});

describe("cheating", () => {
  it("flooding inputs does not move a jet faster than its top speed", () => {
    const { sim, a } = duel();
    const x = a.s.x, z = a.s.z;
    for (let t = 0; t < seconds(3); t++) {
      for (let i = 0; i < 10; i++) send(sim, a, { throttle: 9999, aimYaw: a.s.yaw });
      sim.step();
    }
    const speed = Math.hypot(a.s.x - x, a.s.z - z) / 3;
    assert.ok(speed < 215, `${speed} m/s`);
  });

  it("refuses replayed, reversed and absurd sequence numbers", () => {
    const { sim, a } = duel();
    assert.ok(send(sim, a, { seq: 100 }));
    for (const s of [100, 99, 4e9, -5, 100.5]) assert.ok(!send(sim, a, { seq: s }), String(s));
  });

  it("an idle or lagging player's jet flies itself and stays out of the scenery", () => {
    const sim = new SkySim(0, mulberry32(3));
    const p = sim.addPilot("a", "A");
    place(sim, p, 0, 260, 1100, 0); // heading for the volcano
    for (let t = 0; t < seconds(90); t++) sim.step();
    assert.strictEqual(p.deaths, 0);
    // Coming back with old sequence numbers cannot rewrite the past.
    assert.ok(!sim.pushInput("a", { seq: 5, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0 }));
    assert.ok(sim.pushInput("a", { seq: p.ack + 1, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0 }));
  });
});

describe("bots", () => {
  it("fill the room to 10 and leave one by one as humans join", () => {
    const sim = new SkySim(10, mulberry32(2));
    const count = () => [...sim.pilots.values()].filter((p) => p.bot).length;
    for (let h = 1; h <= 12; h++) {
      sim.addPilot(`h${h}`, `H${h}`);
      assert.strictEqual(count(), Math.max(0, 10 - h));
    }
    for (let h = 12; h >= 1; h--) sim.removePilot(`h${h}`);
    assert.strictEqual(sim.pilots.size, 0, "no bots without humans");
  });

  it("put on a fight for 5 minutes without piling into the scenery", () => {
    const sim = new SkySim(10, mulberry32(9));
    sim.addPilot("h", "H"); // idle: flies itself
    const downs: Record<string, number> = { guns: 0, missile: 0, crash: 0 };
    for (let t = 0; t < seconds(300); t++) {
      sim.step();
      for (const e of sim.events) if (e.type === "down") downs[(e.data.weapon as string) + (e.data.weapon === "crash" && !e.data.by ? "" : "")]++;
      sim.events.length = 0;
      for (const p of sim.pilots.values()) assert.ok(Number.isFinite(p.s.x + p.s.y + p.s.z));
    }
    console.log("      ", JSON.stringify(downs), "idle human deaths:", sim.pilots.get("h").deaths);
    assert.ok(downs.guns + downs.missile >= 20, "they fight");
    assert.ok(downs.crash <= (downs.guns + downs.missile) * 0.25, "they can fly");
  });
});
