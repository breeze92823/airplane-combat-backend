import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { ROOM_MAX_CLIENTS } from "../src/constants.js";
import { getMap, MAP_COUNT } from "../src/shared/maps.js";
import { BASE } from "../src/shared/tuning.js";
import { cleanName } from "../src/rooms/SkyRoom.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("sky room", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  const quiet = (c: any) => {
    for (const t of ["me", "spawn", "hit", "hurt", "bonus", "cash", "down", "flare", "boom"]) c.onMessage(t, () => {});
    return c;
  };

  it("puts a player on their own base at once, among bots, with a server-made id", async () => {
    const room = await colyseus.createRoom<any>("sky", {});
    const c = quiet(await colyseus.connectTo(room, { name: " <b>Ace</b>\u0007 ", userId: "legion_victim", score: 999, cash: 999 }));
    const got: any[] = [];
    c.onMessage("me", (m: any) => got.push(m));
    const s: any = c.state;
    for (let i = 0; i < 100 && !(s.pilots?.size === 15 && got.length > 4); i++) await sleep(50);
    assert.strictEqual(s.pilots.size, 15, "five players with two duplicates each");
    assert.strictEqual([...s.pilots.values()].filter((p: any) => p.leader === c.sessionId && p.name === "bAce/b").length, 2);
    assert.deepStrictEqual(got.at(-1).wings, [0, 0]);
    assert.strictEqual(new Set([...s.pilots.values()].map((p: any) => p.base)).size, 5);
    const me = s.pilots.get(c.sessionId);
    assert.strictEqual(me.name, "bAce/b");
    assert.deepStrictEqual([me.bot, me.score, me.flags & 33], [false, 0, 33]);
    assert.strictEqual(got.at(-1).cash, 0);
    assert.ok(![...s.pilots.keys()].includes("legion_victim"));
    assert.strictEqual([...s.pilots.values()].filter((p: any) => p.bot).length, 4);
    assert.ok(got.length > 4 && got.at(-1).tick > got[0].tick);
  });

  it("simulates inputs, acknowledges them and ignores unknown or forged messages", async () => {
    const room = await colyseus.createRoom<any>("sky", {});
    const c = quiet(await colyseus.connectTo(room, { name: "A" }));
    let me: any;
    c.onMessage("me", (m: any) => (me = m));
    for (let seq = 0; seq < 120; seq++) {
      c.send("input", { seq, aimYaw: 0, aimPitch: 0.2, throttle: 1, roll: 0, buttons: seq === 5 ? 8 : 0, view: 0 });
      c.send("input", { seq: "x" });
      await sleep(33);
    }
    for (let i = 0; i < 100 && !(me?.ack >= 119); i++) await sleep(50);
    assert.ok(me.ack >= 119, `ack ${me.ack}`);
    assert.strictEqual(me.s[18], 0, "launched");
    assert.ok(me.s[8] > 121, "boosting");
    assert.strictEqual((room as any).sim.pilots.get(c.sessionId).score, 0);
  });

  it("shows who joins late what is already broken, and says when it is whole again", async () => {
    const room = await colyseus.createRoom<any>("sky", {});
    quiet(await colyseus.connectTo(room, { name: "A" }));
    const sim = (room as any).sim;
    sim.hitItem(3, 1e6, undefined, 0);
    sim.hitItem(40, 5, undefined, 0);
    const late = quiet(await colyseus.connectTo(room, { name: "B" }));
    const broken = () => late.state.broken as any;
    for (let i = 0; i < 60 && !(broken()?.size >= 2); i++) await sleep(50);
    assert.strictEqual(broken().get("3"), 3);
    assert.ok([1, 2].includes(broken().get("40")));
    sim.breaks[3].back = 0;
    for (let i = 0; i < 60 && broken().has("3"); i++) await sleep(50);
    assert.ok(!broken().has("3"));
  });

  it("has exactly one base for every player", () => {
    assert.strictEqual(ROOM_MAX_CLIENTS, BASE.count);
    for (let i = 0; i < MAP_COUNT; i++) assert.strictEqual(getMap(i).bases.length, ROOM_MAX_CLIENTS);
  });

  it("holds five players, each on their own base: the sixth gets another room", async () => {
    const rooms: any[] = [];
    for (let i = 0; i < 6; i++) rooms.push(quiet(await colyseus.sdk.joinOrCreate("sky", { name: `P${i}` })));
    assert.strictEqual(new Set(rooms.slice(0, 5).map((r) => r.roomId)).size, 1);
    assert.notStrictEqual(rooms[5].roomId, rooms[0].roomId);
    const s: any = rooms[0].state;
    const people = () => [...(s.pilots?.values() ?? [])].filter((p: any) => !p.leader);
    for (let i = 0; i < 60 && !(people().length === 5 && people().every((p: any) => !p.bot)); i++) await sleep(50);
    assert.ok(people().every((p: any) => !p.bot), "the bots made room");
    assert.strictEqual(new Set(people().map((p: any) => p.base)).size, ROOM_MAX_CLIENTS);
  });

  it("cleans names", () => {
    assert.strictEqual(cleanName(undefined), "Pilot");
    assert.strictEqual(cleanName("  \u202e  "), "Pilot");
    assert.strictEqual(cleanName("x".repeat(99)).length, 20);
  });
});
