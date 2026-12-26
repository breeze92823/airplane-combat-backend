import assert from "assert";

import { AA, ARENA, BASE, BTN, GROUND, GUN, HEALTH, MISSILE, PROTECT, SCORE, TICK_RATE } from "../src/shared/tuning.js";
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
    const sim = new SkySim(0, mulberry32(1));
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
      const sim = new SkySim(0, mulberry32(1));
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
      const sim = new SkySim(5, mulberry32(4));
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
    const sim = new SkySim(0, mulberry32(1));
    const p = sim.addPilot("a", "A");
    const b = sim.map.bases[2];
    place(sim, p, b.x, BASE.deck + 1, b.z, 0);
    send(sim, p);
    sim.step();
    assert.ok(!p.alive);
  });
});

describe("bots", () => {
  it("fill the room to 5, one base each, and leave one by one as humans join", () => {
    const sim = new SkySim(undefined, mulberry32(2));
    const count = () => [...sim.pilots.values()].filter((p) => p.bot).length;
    const check = (humans: number) => {
      assert.strictEqual(count(), 5 - humans);
      assert.deepStrictEqual([...sim.pilots.values()].map((p) => p.base).sort(), [0, 1, 2, 3, 4]);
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
