import assert from "assert";

import { AA, ARENA, BASE, BTN, CASH, GROUND, GUN, HEALTH, MAX_CHASERS, MISSILE, PROTECT, SCORE, TICK_RATE, WING } from "../src/shared/tuning.js";
import { createFlight } from "../src/shared/flight.js";
import { mulberry32 } from "../src/shared/math.js";
import { SHIP_KINDS, shipAt, SHIPS } from "../src/shared/ships.js";
import { targetAt } from "../src/shared/targets.js";
import { SkySim, type Pilot } from "../src/sim/world.js";

const seconds = (n: number) => Math.round(n * TICK_RATE);

// Two humans, no bots, placed by hand over open water.
function duel(gap = 300) {
  const sim = new SkySim(0, mulberry32(5), 0);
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
      const sim = new SkySim(0, mulberry32(run + 1), 0);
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
    const sim = new SkySim(0, () => 0.25, 0); // gauss() = 0: no spread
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
    const sim = new SkySim(0, mulberry32(1), 0);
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
    sim.spawn(b);
    b.s.ground = GROUND.AIR;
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

  it("respawns on the own runway after 3 s, protected for longer after two deaths in a row", () => {
    const { sim, a, b } = duel();
    for (const want of [3, 5]) {
      place(sim, b, -1300, 400, 1500, 0);
      sim.hurt(b, a, 100, "guns");
      for (let t = 0; t < seconds(3) + 2 && !b.alive; t++) sim.step();
      assert.ok(b.alive && b.protect > want - 0.2 && b.protect <= want);
      assert.strictEqual(b.hp, HEALTH.max);
      const at = sim.map.bases[b.base].park;
      assert.deepStrictEqual([b.s.x, b.s.y, b.s.z, b.s.ground], [at.x, at.y, at.z, GROUND.PARKED]);
    }
  });

  it("repairs 8 hp/s after 6 s without damage", () => {
    const { sim, a, b } = duel();
    b.kit = { ...b.kit, power: "" }; // without the Sparrow's quicker repair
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
    const sim = new SkySim(0, mulberry32(3), 0);
    const p = sim.addPilot("a", "A");
    place(sim, p, 0, 260, 1100, 0); // heading for the volcano
    for (let t = 0; t < seconds(90); t++) sim.step();
    assert.strictEqual(p.deaths, 0);
    // Coming back with old sequence numbers cannot rewrite the past.
    assert.ok(!sim.pushInput("a", { seq: 5, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0 }));
    assert.ok(sim.pushInput("a", { seq: p.ack + 1, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0 }));
  });
});

describe("home bases", () => {
  it("stand in open sea, evenly spaced and well inside the arena", () => {
    const { map } = new SkySim(0);
    assert.strictEqual(map.bases.length, BASE.count);
    for (const b of map.bases) {
      assert.ok(Math.hypot(b.x, b.z) + 450 < ARENA.turnBack);
      for (let a = 0; a < 7; a += 0.2) assert.ok(map.heightAt(b.x + Math.cos(a) * 200, b.z + Math.sin(a) * 200) < 0);
      for (const o of map.bases) if (o !== b) assert.ok(Math.hypot(o.x - b.x, o.z - b.z) > 2300);
      assert.ok(map.hits(b.x, BASE.deck, b.z, 1), "the deck is solid");
      assert.ok(!map.hits(b.park.x, b.park.y + 3, b.park.z, 4), "the parking spot is free");
    }
  });

  it("hold a new player on the runway, safe, until they launch", () => {
    const sim = new SkySim(0, mulberry32(1), 0);
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    const at = { ...a.s };
    for (let t = 0; t < seconds(20); t++) {
      send(sim, a, { throttle: 1, buttons: BTN.FIRE | BTN.FLARE | BTN.MISSILE });
      sim.step();
    }
    assert.deepStrictEqual([a.s.x, a.s.y, a.s.z, a.s.ground, a.firing, a.flareIn], [at.x, at.y, at.z, GROUND.PARKED, false, 0]);
    sim.hurt(a, b, 50, "guns");
    assert.strictEqual(a.hp, HEALTH.max);
    assert.ok(!sim.canLock(b, a, { x: 0, y: 0, z: -1 }));
    // An idle player is not flown away either.
    for (let t = 0; t < seconds(20); t++) sim.step();
    assert.strictEqual(a.s.ground, GROUND.PARKED);
  });

  it("launch every jet cleanly, whatever the player aims at, and start the protection in the air", () => {
    for (let base = 0; base < BASE.count; base++) {
      const sim = new SkySim(0, mulberry32(1), 0);
      for (let i = 0; i <= base; i++) sim.addPilot(`p${i}`, "P");
      const p = sim.pilots.get(`p${base}`);
      assert.strictEqual(p.base, base);
      send(sim, p, { buttons: BTN.LAUNCH });
      let t = 0;
      for (; t < seconds(6) && (t === 0 || p.s.ground); t++) {
        sim.step();
        send(sim, p, { aimYaw: 2, aimPitch: -1 });
      }
      assert.ok(t < seconds(4), `${t} steps`);
      assert.ok(p.alive && p.s.speed > 100 && p.protect > PROTECT.spawn - 0.1);
      // Straight on, hands off: out of the base and over the sea without touching anything.
      let safe = 0;
      while (sim.safe(p) && safe++ < seconds(6)) { send(sim, p, { aimPitch: 0.1 }); sim.step(); }
      assert.ok(p.protect > PROTECT.spawn - 0.1, "protected on the way out of the base");
      for (let k = 0; k < seconds(3) + 1; k++) { send(sim, p, { aimPitch: 0.1 }); sim.step(); }
      assert.ok(p.alive);
      assert.strictEqual(p.protect, 0);
    }
  });

  // b's base is number 1; a is the stranger. dist: from its middle, straight above unless `side`.
  function visit(dist: number, side = true) {
    const { sim, a, b } = duel();
    const base = sim.map.bases[b.base];
    const hold = () => {
      place(sim, a, base.x + (side ? dist : 0), BASE.deck + (side ? 0 : dist), base.z, 0);
      a.s.y = Math.max(a.s.y, 60);
    };
    return { sim, a, b, base, hold };
  }

  it("shoot strangers down in 2 s, at any height and through flares, for nobody's profit", () => {
    for (const side of [true, false]) {
      const { sim, a, b, hold } = visit(300, side);
      let t = 0;
      for (; a.alive && t < 300; t++) {
        hold();
        send(sim, a, { buttons: t % 2 ? BTN.FLARE : 0 });
        sim.step();
      }
      assert.ok(t >= seconds(1.7) && t <= seconds(2.1), `${t} steps`);
      assert.deepStrictEqual([b.score, b.kills, a.deaths], [0, 0, 1]);
      const down = ofType(sim, "down")[0].data;
      assert.deepStrictEqual([down.by, down.weapon, down.baseOf], ["", "aa", "b"]);
    }
  });

  it("leave everybody alone outside 450 m, and the owner always", () => {
    const { sim, a, b, base, hold } = visit(AA.range + 20);
    for (let t = 0; t < seconds(5); t++) {
      hold();
      place(sim, b, base.x, 200, base.z, 0);
      sim.step();
    }
    assert.deepStrictEqual([a.hp, b.hp], [HEALTH.max, HEALTH.max]);
  });

  it("give the takedown to a recent attacker, never to the owner", () => {
    for (const [attacker, ago, paid] of [["c", 1, true], ["c", 6, false], ["b", 1, false]] as const) {
      const { sim, a, b, hold } = visit(300);
      const c = sim.addPilot("c", "C");
      place(sim, a, -1400, 400, 1400, Math.PI); // away from every base
      sim.hurt(a, attacker === "c" ? c : b, 30, "guns");
      for (let t = 0; t < seconds(ago); t++) sim.step();
      a.hp = 5; // it repairs itself a little meanwhile
      for (let t = 0; t < 10 && a.alive; t++) { hold(); sim.step(); }
      assert.ok(!a.alive);
      assert.deepStrictEqual([c.kills, b.kills, b.score], [paid ? 1 : 0, 0, 0], `${attacker} ${ago} s ago`);
    }
  });

  it("keep the owner safe from guns and missiles, and their own weapons off", () => {
    const { sim, a, b, base } = visit(0);
    const park = () => {
      const d = AA.range - 30;
      place(sim, b, base.x + d, 60, base.z, Math.PI / 2);
      place(sim, a, base.x + AA.range + 150, 60, base.z, Math.PI / 2);
    };
    for (let t = 0; t < seconds(4); t++) {
      park();
      send(sim, a, { buttons: BTN.FIRE | (t % 2 ? BTN.MISSILE : 0) });
      send(sim, b);
      sim.step();
    }
    assert.deepStrictEqual([b.hp, a.lockId, sim.missiles.size], [HEALTH.max, "", 0]);
    // The other way round: the owner aims out at the stranger.
    for (let t = 0; t < seconds(4); t++) {
      park();
      b.s.yaw = -Math.PI / 2;
      send(sim, b, { aimYaw: -Math.PI / 2, buttons: BTN.FIRE | (t % 2 ? BTN.MISSILE : 0) });
      send(sim, a);
      sim.step();
    }
    assert.deepStrictEqual([a.hp, b.lockId, b.firing, sim.missiles.size], [HEALTH.max, "", false, 0]);
  });

  it("a missile gives up on a jet that makes it home", () => {
    const { sim, a, b, base } = visit(0);
    place(sim, b, base.x + AA.range + 100, 60, base.z, 0);
    sim.missiles.set("m", { id: "m", owner: "a", target: "b", x: base.x + 900, y: 60, z: base.z, yaw: Math.PI / 2, pitch: 0, life: 6 });
    sim.step();
    assert.strictEqual(sim.missiles.get("m").target, "b");
    place(sim, b, base.x + AA.range - 20, 60, base.z, 0);
    sim.step();
    assert.strictEqual(sim.missiles.get("m").target, "");
    assert.ok(a.alive);
  });

  it("the autopilot at the arena edge flies around them", () => {
    // Behind, beside and between the bases, heading out: nobody may be shot down on the way back.
    for (let i = 0; i < 48; i++) {
      const sim = new SkySim(5, mulberry32(4), 0);
      const a = sim.addPilot("a", "A");
      const w = (i / 48) * Math.PI * 2;
      const own = sim.map.bases[a.base];
      place(sim, a, Math.cos(w) * 2650, 200, Math.sin(w) * 2650, Math.atan2(-Math.cos(w), -Math.sin(w)));
      let back = false;
      for (let t = 0; t < seconds(25) && !back; t++) {
        send(sim, a, { aimYaw: Math.atan2(-Math.cos(w), -Math.sin(w)) });
        for (const p of sim.pilots.values()) if (p !== a) { p.s = createFlight(own.park.x, own.park.y, own.park.z, 0, 0, GROUND.PARKED); p.protect = 9; }
        sim.step();
        back = a.s.x ** 2 + a.s.z ** 2 < ARENA.release ** 2 && !a.s.auto;
      }
      assert.ok(back && a.alive && ofType(sim, "hurt").length === 0, `heading ${i}`);
    }
  });

  it("are solid: flying into the deck is a crash", () => {
    const sim = new SkySim(0, mulberry32(1), 0);
    const p = sim.addPilot("a", "A");
    const b = sim.map.bases[2];
    place(sim, p, b.x, BASE.deck + 1, b.z, 0);
    send(sim, p);
    sim.step();
    assert.ok(!p.alive);
  });
});

describe("buildings and ships", () => {
  it("are solid where they stand and where they have sailed to", () => {
    const { sim, a } = duel();
    for (const p of sim.map.places) {
      const part = p.parts[0];
      assert.ok(sim.map.hits(p.x + (part.x * Math.cos(p.yaw) + part.z * Math.sin(p.yaw)), p.y0 + part.y, p.z + (part.z * Math.cos(p.yaw) - part.x * Math.sin(p.yaw)), 1), p.kind);
    }
    for (const t of [0, 100, 5000]) {
      for (const ship of SHIPS) {
        const at = shipAt(ship, t, { x: 0, z: 0, yaw: 0 });
        assert.ok(sim.map.hits(at.x, 4, at.z, 1, t));
        assert.ok(!sim.map.hits(at.x, 4, at.z, 1), "nothing there without a time");
        assert.ok(!sim.map.hits(at.x, 4, at.z, 1, t + 40), "it sailed on");
      }
    }
    const at = shipAt(SHIPS[1], sim.time + 1, { x: 0, z: 0, yaw: 0 });
    place(sim, a, at.x, 8, at.z - 70, Math.PI);
    a.protect = 0;
    for (let t = 0; t < seconds(1.5) && a.alive; t++) { send(sim, a); sim.step(); }
    assert.ok(!a.alive, "flew into the cargo ship");
  });

  it("ships keep clear of land, bases, rocks and each other", () => {
    const { sim } = duel();
    const reachOf = (i: number): number => (SHIP_KINDS as any)[SHIPS[i].kind].reach;
    const at = SHIPS.map(() => ({ x: 0, z: 0, yaw: 0 }));
    for (let t = 0; t < 3600; t += 7) {
      SHIPS.forEach((s, i) => shipAt(s, t, at[i]));
      at.forEach((p, i) => {
        const reach = reachOf(i);
        assert.ok(sim.map.heightAt(p.x, p.z) < -10);
        for (let a = 0; a < 6.2; a += 0.52) assert.ok(!sim.map.hits(p.x + Math.cos(a) * reach, 6, p.z + Math.sin(a) * reach, 2), `${SHIPS[i].kind} ${i}`);
        for (let k = 0; k < i; k++) assert.ok(Math.hypot(p.x - at[k].x, p.z - at[k].z) > reach + reachOf(k));
      });
    }
  });
});

describe("balloons, tanks and cargo", () => {
  it("pay a little once, come back later, and leave bots out", () => {
    const { sim, a } = duel();
    assert.ok(sim.map.targets.length <= 32 && sim.map.targets.length >= 14, "they fit into the bits of the state");
    for (const kind of ["balloon", "tank", "cargo"]) assert.ok(sim.map.targets.some((t: any) => t.kind === kind), kind);
    const t = sim.map.targets.find((o: any) => o.kind === "balloon");
    const shootAt = () => {
      const at = targetAt(t, sim.time, { x: 0, y: 0, z: 0 });
      place(sim, a, at.x, at.y, at.z + 260, 0);
      a.hp = 100;
      for (let k = 0; k < seconds(1); k++) { send(sim, a, { buttons: BTN.FIRE }); sim.step(); }
    };
    shootAt();
    assert.strictEqual(ofType(sim, "pop").length, 1);
    assert.deepStrictEqual([a.cash, a.score, sim.targets[t.index].health <= 0], [5, 5, true]);
    shootAt();
    assert.strictEqual(a.cash, 5, "nothing left to shoot");
    for (let k = 0; k < seconds(90); k++) { a.protect = 1; a.s.x = a.s.z = 0; a.s.y = 700; sim.step(); }
    assert.ok(sim.targets[t.index].health > 0, "back again");
  });

  it("stand in the open: not in land, not near a base", () => {
    const { sim } = duel();
    for (const t of sim.map.targets) {
      assert.ok(sim.map.heightAt(t.x, t.z) < t.y, `${t.kind} ${t.index}`);
      if (t.kind !== "tank") for (const b of sim.map.bases) assert.ok(Math.hypot(b.x - t.x, b.z - t.z) > AA.range + 60);
    }
  });
});

describe("landing", () => {
  it("brings the jet to its parking spot from anywhere over the base, repaired and rearmed", () => {
    const rand = mulberry32(12);
    const times: number[] = [];
    for (let i = 0; i < 250; i++) {
      const sim = new SkySim(0, mulberry32(1), 0);
      for (let k = 0; k <= i % 5; k++) sim.addPilot(`p${k}`, "P");
      const p = sim.pilots.get(`p${i % 5}`);
      const base = sim.map.bases[p.base];
      const w = rand() * 7, r = rand() * 330;
      place(sim, p, base.x + Math.cos(w) * r, 60 + rand() * 250, base.z + Math.sin(w) * r, rand() * 6.28 - 3.14);
      p.s.speed = 75 + rand() * 125;
      p.s.pitch = rand() - 0.5;
      p.hp = 20;
      p.missiles = 0;
      p.reloads = [5, 7];
      let t = 0;
      for (; t < seconds(60) && p.s.ground !== GROUND.PARKED; t++) {
        const was = { ...p.s };
        send(sim, p, { buttons: t ? BTN.FIRE | BTN.MISSILE : BTN.LAND, aimYaw: 1, aimPitch: -1 });
        sim.step();
        const moved = Math.hypot(p.s.x - was.x, p.s.y - was.y, p.s.z - was.z);
        assert.ok(p.alive && p.s.y >= BASE.parkY && moved < 210 / TICK_RATE, `run ${i}: ${moved} m in a step`);
        assert.ok(sim.safe(p));
      }
      times.push(t / TICK_RATE);
      assert.deepStrictEqual([p.s.x, p.s.y, p.s.z, p.s.speed, p.s.ground], [base.park.x, BASE.parkY, base.park.z, 0, GROUND.PARKED], `run ${i}`);
      assert.deepStrictEqual([p.hp, p.missiles, p.reloads.length], [HEALTH.max, MISSILE.carried, 0]);
    }
    times.sort((x, y) => x - y);
    console.log(`      landing takes ${times[0].toFixed(1)} to ${times.at(-1).toFixed(1)} s, usually ${times[125].toFixed(1)} s`);
    assert.ok(times.at(-1) < 30);
  });

  it("only works at the own base, and the jet can take off again", () => {
    const { sim, a, b } = duel();
    for (const [base, lands] of [[b.base, false], [a.base, true]] as const) {
      const at = sim.map.bases[base];
      place(sim, a, at.x, 200, at.z, 0);
      a.protect = 1;
      send(sim, a, { buttons: BTN.LAND });
      sim.step();
      assert.strictEqual(a.s.ground === GROUND.LANDING, lands);
    }
    for (let t = 0; t < seconds(40) && a.s.ground !== GROUND.PARKED; t++) { send(sim, a); sim.step(); }
    send(sim, a, { buttons: BTN.LAUNCH });
    for (let t = 0; t < seconds(4); t++) { sim.step(); send(sim, a, { aimPitch: 0.1 }); }
    assert.ok(a.alive && a.s.ground === GROUND.AIR);
  });

  it("finishes by itself when the player drops out, and duplicates on their pads wait", () => {
    const sim = new SkySim(0, mulberry32(2));
    const a = sim.addPilot("a", "A");
    const at = sim.map.bases[a.base];
    place(sim, a, at.x, 200, at.z, 0);
    send(sim, a, { buttons: BTN.LAND });
    for (let t = 0; t < seconds(40); t++) sim.step();
    assert.strictEqual(a.s.ground, GROUND.PARKED);
    for (const i of [0, 1]) assert.strictEqual(sim.pilots.get(`a/${i}`).s.ground, GROUND.PARKED);
  });
});

describe("money", () => {
  // Brings v down in one go, wherever it is.
  function down(sim: SkySim, v: Pilot, by: Pilot) {
    v.alive = true;
    v.hp = v.maxHp;
    v.damage.clear();
    place(sim, v, 0, 700, 600, 0);
    sim.hurt(v, by, v.maxHp, "guns");
    assert.ok(!v.alive);
  }
  function setup(wings = 2) {
    const sim = new SkySim(0, mulberry32(3), wings);
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    const bot = sim.addPilot("x", "X", { bot: true });
    return { sim, a, b, bot };
  }

  it("pays for players, bots, duplicates and assists", () => {
    const { sim, a, b, bot } = setup();
    down(sim, b, a);
    assert.strictEqual(a.cash, 100);
    down(sim, bot, a);
    assert.strictEqual(a.cash, 160);
    down(sim, sim.pilots.get("x/0"), a);
    assert.strictEqual(a.cash, 190);
    assert.deepStrictEqual(ofType(sim, "cash").map((e) => [e.to, e.data.amount]), [["a", 100], ["a", 60], ["a", 30]]);
    // An assist, and the full pay for the one who finished it.
    bot.alive = true;
    bot.hp = 100;
    bot.damage.clear();
    place(sim, bot, 0, 700, 600, 0);
    sim.hurt(bot, a, 40, "guns");
    sim.hurt(bot, b, 60, "guns");
    assert.deepStrictEqual([a.cash, b.cash], [190 + CASH.assist, CASH.botTakedown]);
  });

  it("pays half for what your duplicates bring down", () => {
    const { sim, a, b, bot } = setup();
    const w = sim.pilots.get("a/0");
    down(sim, b, w);
    down(sim, bot, w);
    down(sim, sim.pilots.get("x/1"), w);
    assert.deepStrictEqual([a.cash, w.cash], [50 + 30 + 15, 0]);
  });

  it("pays less and less for the same person, bots in full, and recovers after five minutes", () => {
    const { sim, a, b, bot } = setup();
    const got = (v: Pilot) => { const was = a.cash; down(sim, v, a); return a.cash - was; };
    assert.deepStrictEqual([1, 2, 3, 4, 5].map(() => got(b)), [100, 50, 25, 0, 0]);
    // Their duplicates have a count of their own, shared by the two.
    assert.deepStrictEqual(["b/0", "b/1", "b/0", "b/1"].map((id) => got(sim.pilots.get(id))), [30, 15, 8, 0]);
    assert.deepStrictEqual([1, 2, 3, 4, 5].map(() => got(bot)), [60, 60, 60, 60, 60]);
    sim.tick += seconds(CASH.repeatWindow) - 1;
    assert.strictEqual(got(b), 0);
    sim.tick += 2;
    assert.strictEqual(got(b), 100);
  });

  it("pays nobody for crashes, and a base owner nothing for their guns", () => {
    const { sim, a, b } = setup(0);
    place(sim, b, 0, 60, 0, 0); // inside the volcano
    send(sim, b);
    sim.step();
    assert.ok(!b.alive);
    const base = sim.map.bases[a.base];
    b.alive = true;
    for (let t = 0; t < seconds(3) && b.alive; t++) { place(sim, b, base.x + 300, 60, base.z, 0); sim.step(); }
    assert.ok(!b.alive);
    assert.deepStrictEqual([a.cash, b.cash, ofType(sim, "cash").length], [0, 0, 0]);
  });

  it("style points are not money, and dying costs nothing", () => {
    const { sim, a, b } = setup(0);
    a.nemesis = "b"; // payback: more score, the same money
    down(sim, b, a);
    assert.deepStrictEqual([a.score, a.cash], [SCORE.takedown + SCORE.payback, 100]);
    down(sim, a, b);
    assert.strictEqual(a.cash, 100);
  });
});

describe("duplicates", () => {
  // Two humans with their duplicates, everybody in the air and far from the bases.
  function teams() {
    const sim = new SkySim(0, mulberry32(3));
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    const wa = [0, 1].map((i) => sim.pilots.get(`a/${i}`));
    const wb = [0, 1].map((i) => sim.pilots.get(`b/${i}`));
    place(sim, a, -700, 700, -900, 0);
    place(sim, b, 700, 700, 900, 0);
    wa.forEach((w, i) => place(sim, w, -720 + i * 40, 700, -860, 0));
    wb.forEach((w, i) => place(sim, w, 680 + i * 40, 700, 940, 0));
    sim.events.length = 0;
    return { sim, a, b, wa, wb };
  }

  it("wait on their pads with 60 health and follow their leader up", () => {
    const sim = new SkySim(0, mulberry32(1));
    const a = sim.addPilot("a", "A");
    const wings = [0, 1].map((i) => sim.pilots.get(`a/${i}`));
    for (let t = 0; t < seconds(5); t++) { send(sim, a); sim.step(); }
    const pads = sim.map.bases[a.base].pads;
    wings.forEach((w, i) => assert.deepStrictEqual([w.s.x, w.s.z, w.s.ground, w.hp, w.missiles], [pads[i].x, pads[i].z, GROUND.PARKED, WING.health, 0]));
    send(sim, a, { buttons: BTN.LAUNCH });
    for (let t = 0; t < seconds(25); t++) { sim.step(); send(sim, a, { aimPitch: a.s.y < 650 ? 0.4 : 0 }); }
    for (const w of wings) {
      const gap = Math.hypot(w.s.x - a.s.x, w.s.y - a.s.y, w.s.z - a.s.z);
      assert.ok(w.alive && gap < 90, `${gap.toFixed(0)} m from the leader`);
    }
  });

  it("stay in formation through turns", () => {
    const { sim, a, wa } = teams();
    place(sim, a, 0, 700, 600, 0); // open sky over the middle
    wa.forEach((w, i) => place(sim, w, -20 + i * 40, 700, 640, 0));
    let worst = 0;
    for (let t = 0; t < seconds(40); t++) {
      send(sim, a, { aimYaw: Math.sin(t / 110) * 2.5, aimPitch: (700 - a.s.y) / 400 });
      sim.step();
      if (t > seconds(8)) for (const w of wa) worst = Math.max(worst, Math.hypot(w.s.x - a.s.x, w.s.y - a.s.y, w.s.z - a.s.z));
    }
    console.log(`      furthest from the leader: ${worst.toFixed(0)} m`);
    assert.ok(worst < 260, `${worst} m`);
  });

  it("never hurt or lock their own side", () => {
    const { sim, a, b, wa } = teams();
    sim.hurt(wa[0], a, 30, "guns");
    sim.hurt(a, wa[0], 30, "guns");
    sim.hurt(wa[1], wa[0], 30, "guns");
    assert.deepStrictEqual([a.hp, wa[0].hp, wa[1].hp], [HEALTH.max, WING.health, WING.health]);
    assert.ok(!sim.canLock(a, wa[0], { x: 0, y: 0, z: 1 }));
    place(sim, b, -700, 700, -1200, 0);
    place(sim, wa[0], -700, 700, -1000, 0); // in the line of fire
    a.histFrom = b.histFrom = wa[0].histFrom = -100;
    for (let t = 0; t < 30; t++) { send(sim, a, { buttons: BTN.FIRE }); send(sim, b); sim.step(); }
    assert.strictEqual(wa[0].hp, WING.health);
  });

  it("attack what the leader hits, and whoever hits the leader", () => {
    for (const attack of [true, false]) {
      const { sim, a, b, wa, wb } = teams();
      place(sim, b, -300, 700, -900, 0); // beside a, out of its sights
      for (const w of wb) sim.removePilot(w.id);
      if (attack) sim.hurt(b, a, 5, "guns");
      else sim.hurt(a, b, 5, "guns");
      for (let t = 0; t < seconds(1); t++) { send(sim, a); send(sim, b); sim.step(); }
      assert.deepStrictEqual(wa.map((w) => w.bot.target), ["b", "b"]);
      let hits = 0;
      for (let t = 0; t < seconds(40); t++) {
        sim.hurt(b, a, 0.001, "guns");
        b.hp = HEALTH.max;
        send(sim, a, { aimYaw: t / 60 }); send(sim, b, { aimYaw: t / 60 });
        sim.step();
        hits += ofType(sim, "hit").filter((e) => e.to !== "a").length;
        sim.events.length = 0;
      }
      assert.ok(hits > 0, "they do hit something");
    }
  });

  it("leave their target alone once it is home, and never follow into a base", () => {
    const { sim, a, b, wa } = teams();
    const base = sim.map.bases[b.base];
    place(sim, a, base.x * 0.6, 300, base.z * 0.6, base.yaw + Math.PI);
    wa.forEach((w, i) => place(sim, w, base.x * 0.58 + i * 30, 300, base.z * 0.58, base.yaw + Math.PI));
    for (let t = 0; t < seconds(20); t++) {
      place(sim, b, base.x, 200, base.z, 0);
      place(sim, a, base.x * 0.7, 300, base.z * 0.7, base.yaw + Math.PI);
      send(sim, a); send(sim, b);
      sim.step();
      for (const w of wa) assert.ok(w.bot.target !== "b" && Math.hypot(w.s.x - base.x, w.s.z - base.z) > AA.range, `${t}`);
    }
  });

  it("pay their owner half, or all of it when the owner did real damage", () => {
    const { sim, a, b, wa, wb } = teams();
    sim.hurt(b, wa[0], 100, "guns");
    assert.deepStrictEqual([a.score, a.kills, a.streak, b.deaths, b.nemesis], [SCORE.takedown / 2, 1, 0, 1, "a"]);
    assert.strictEqual(ofType(sim, "down")[0].data.byWing, true);
    sim.hurt(wb[0], a, 60, "guns");
    assert.strictEqual(a.score, SCORE.takedown / 2 + SCORE.wingTakedown);
    assert.deepStrictEqual([a.kills, b.deaths], [1, 1], "a duplicate is not a takedown");
    a.score = 0;
    b.alive = true;
    b.hp = 100;
    b.damage.clear();
    place(sim, b, 700, 700, 900, 0);
    sim.hurt(b, a, 60, "guns");
    sim.hurt(b, wa[1], 40, "guns");
    assert.strictEqual(a.score, SCORE.takedown);
  });

  it("come back to their pad after 20 s, and leave with their owner", () => {
    const { sim, a, b, wa } = teams();
    sim.hurt(wa[0], b, 60, "guns");
    place(sim, a, 0, 0, 0, 0);
    a.s = createFlight(sim.map.bases[a.base].park.x, 16.9, sim.map.bases[a.base].park.z, 0, 0, GROUND.PARKED);
    let t = 0;
    while (!wa[0].alive && t < seconds(30)) { sim.step(); t++; }
    assert.ok(Math.abs(t - seconds(WING.respawn)) <= 2, `${t} steps`);
    assert.strictEqual(wa[0].s.ground, GROUND.PARKED);
    sim.removePilot("a");
    assert.deepStrictEqual([...sim.pilots.keys()], ["b", "b/0", "b/1"]);
  });

  it("circle safely at home while the leader is on the ground", () => {
    const { sim, a, wa } = teams();
    const base = sim.map.bases[a.base];
    a.s = createFlight(base.park.x, base.park.y, base.park.z, base.yaw, 0, GROUND.PARKED);
    for (let t = 0; t < seconds(50); t++) sim.step();
    for (const w of wa) assert.ok(w.alive && w.deaths === 0 && sim.safe(w), `${Math.hypot(w.s.x - base.x, w.s.z - base.z)}`);
  });

  it("no more than three server-flown jets hunt one player", () => {
    const sim = new SkySim(undefined, mulberry32(6));
    const h = sim.addPilot("h", "H");
    for (let t = 0; t < seconds(60); t++) {
      h.hp = HEALTH.max;
      h.protect = 0;
      if (t % 300 === 0) place(sim, h, 0, 650, 0, 0);
      sim.step();
      const hunters = [...sim.pilots.values()].filter((p) => p.alive && p.bot?.target === "h").length;
      assert.ok(hunters <= MAX_CHASERS, `${hunters}`);
    }
  });
});

describe("bots", () => {
  it("fill the room to 5, one base each, and leave one by one as humans join", () => {
    const sim = new SkySim(undefined, mulberry32(2));
    const count = () => sim.players.filter((p) => p.bot).length;
    const check = (humans: number) => {
      assert.strictEqual(count(), 5 - humans);
      assert.strictEqual(sim.pilots.size, 15, "everybody has two duplicates");
      assert.deepStrictEqual(sim.players.map((p) => p.base).sort(), [0, 1, 2, 3, 4]);
    };
    for (let h = 1; h <= 5; h++) {
      sim.addPilot(`h${h}`, `H${h}`);
      check(h);
    }
    const kept = sim.pilots.get("h1").base;
    for (let h = 5; h >= 2; h--) {
      sim.removePilot(`h${h}`);
      check(h - 1);
    }
    assert.strictEqual(sim.pilots.get("h1").base, kept, "nobody is moved to another base");
    sim.removePilot("h1");
    assert.strictEqual(sim.pilots.size, 0, "no bots without humans");
  });

  it("put on a fight for 5 minutes without piling into the scenery", () => {
    const sim = new SkySim(undefined, mulberry32(9));
    place(sim, sim.addPilot("h", "H"), 0, 300, 1100, 0); // idle: flies itself until shot down, then waits at its base
    const downs: Record<string, number> = { guns: 0, missile: 0, crash: 0, aa: 0 };
    for (let t = 0; t < seconds(300); t++) {
      sim.step();
      for (const e of sim.events) if (e.type === "down") downs[(e.data.weapon as string) + (e.data.weapon === "crash" && !e.data.by ? "" : "")]++;
      sim.events.length = 0;
      for (const p of sim.pilots.values()) assert.ok(Number.isFinite(p.s.x + p.s.y + p.s.z));
    }
    console.log("      ", JSON.stringify(downs), "idle human deaths:", sim.pilots.get("h").deaths);
    assert.ok(downs.guns + downs.missile >= 8, "they fight"); // 2 per bot
    assert.ok(downs.aa <= 1, "they keep out of other bases");
    assert.ok(downs.crash <= (downs.guns + downs.missile) * 0.25, "they can fly");
  });
});
