import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { cleanName } from "../src/rooms/SkyRoom.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("sky room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  const quiet = (c: any) => {
    for (const t of ["me", "spawn", "hit", "hurt", "bonus", "down", "flare", "boom"]) c.onMessage(t, () => {});
    return c;
  };

  it("puts a player in the air at once, among bots, with a server-made id", async () => {
    const room = await colyseus.createRoom<any>("sky", {});
    const c = quiet(await colyseus.connectTo(room, { name: " <b>Ace</b>\u0007 ", userId: "legion_victim", score: 999 }));
    const got: any[] = [];
    c.onMessage("me", (m: any) => got.push(m));
    const s: any = c.state;
    for (let i = 0; i < 100 && !(s.pilots?.size === 10 && got.length > 4); i++) await sleep(50);
    assert.strictEqual(s.pilots.size, 10);
    const me = s.pilots.get(c.sessionId);
    assert.strictEqual(me.name, "bAce/b");
    assert.deepStrictEqual([me.bot, me.score, me.flags & 1], [false, 0, 1]);
    assert.ok(![...s.pilots.keys()].includes("legion_victim"));
    assert.strictEqual([...s.pilots.values()].filter((p: any) => p.bot).length, 9);
    assert.ok(got.length > 4 && got.at(-1).tick > got[0].tick);
  });

  it("simulates inputs, acknowledges them and ignores unknown or forged messages", async () => {
    const room = await colyseus.createRoom<any>("sky", {});
    const c = quiet(await colyseus.connectTo(room, { name: "A" }));
    let me: any;
    c.onMessage("me", (m: any) => (me = m));
    for (let seq = 0; seq < 20; seq++) {
      c.send("input", { seq, aimYaw: 0, aimPitch: 0, throttle: 1, roll: 0, buttons: 0, view: 0 });
      c.send("input", { seq: "x" });
      await sleep(33);
    }
    for (let i = 0; i < 100 && !(me?.ack >= 19); i++) await sleep(50);
    assert.ok(me.ack >= 19, `ack ${me.ack}`);
    assert.ok(me.s[8] > 121, "boosting");
    assert.strictEqual((room as any).sim.pilots.get(c.sessionId).score, 0);
  });

  it("cleans names", () => {
    assert.strictEqual(cleanName(undefined), "Pilot");
    assert.strictEqual(cleanName("  \u202e  "), "Pilot");
    assert.strictEqual(cleanName("x".repeat(99)).length, 20);
  });
});
