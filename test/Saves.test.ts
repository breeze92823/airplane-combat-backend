import assert from "assert";
import { createServer, type Server } from "node:http";

import { finishSaves, Seat } from "../src/bank.js";
import { __setPlayersForTest } from "../src/db.js";
import { verifyToken } from "../src/identity.js";
import { addCash as add, loadSave, takeFromGuest } from "../src/saves.js";
import { SkySim, type Pilot } from "../src/sim/world.js";
import { CASH, TICK_RATE } from "../src/shared/tuning.js";
import { FakePlayers } from "./fakePlayers.js";
import { testServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (ok()) return;
  assert.fail(`still not: ${ok}`);
}

// Stands in for Bloxity: "good:<id>[:<guest>]" is a valid token of that user.
let api: Server;
let answer: number | null = null; // an HTTP status instead
let asked: any[] = [];
let db: FakePlayers;
const cash = (id: string) => db.docs.get(id)?.cash;
const addCash = async (...a: Parameters<typeof add>) => (await add(...a)).cash;
const loadCash = async (...a: Parameters<typeof loadSave>) => (await loadSave(...a)).cash;

describe("accounts and saved Cash", () => {
  let oldUrl: string;
  before(async () => {
    api = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const token = (req.headers.authorization ?? "").replace("Bearer ", "");
        asked.push({ method: req.method, url: req.url, token, body: JSON.parse(raw) });
        const [kind, id, guest] = token.split(":");
        res.statusCode = answer ?? (kind === "good" ? 200 : kind === "odd" ? 200 : 401);
        res.end(kind === "odd" ? '{"user":{"_id":{"$ne":1}}}' : JSON.stringify({ valid: true, user: { _id: id, displayName: `Name ${id}` }, carriedFrom: guest ? [guest] : undefined }));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    oldUrl = process.env.BLOXITY_API_URL;
    process.env.BLOXITY_API_URL = `http://127.0.0.1:${(api.address() as any).port}/`;
  });
  after(() => {
    api.close();
    if (oldUrl === undefined) delete process.env.BLOXITY_API_URL;
    else process.env.BLOXITY_API_URL = oldUrl;
    __setPlayersForTest(null);
  });
  beforeEach(() => {
    answer = null;
    asked = [];
    db = new FakePlayers();
    __setPlayersForTest(db as any);
  });
  afterEach(async () => {
    db.broken = false;
    await finishSaves(3000);
  });

  describe("token check", () => {
    it("asks Bloxity the way the docs say, and believes only its answer", async () => {
      assert.deepStrictEqual(await verifyToken("good:u1:g1"), { status: "ok", who: { id: "u1", name: "Name u1", carriedFrom: ["g1"] } });
      assert.deepStrictEqual(asked, [{ method: "POST", url: "/v1/auth/game-token/verify", token: "good:u1:g1", body: { gameSlug: "airplane-combat" } }]);
    });
    it("tells a refused token from a Bloxity that does not answer", async () => {
      assert.strictEqual((await verifyToken("bad")).status, "refused");
      assert.strictEqual((await verifyToken("odd")).status, "down", "an id that is not text");
      answer = 503;
      assert.strictEqual((await verifyToken("good:u1")).status, "down");
      const url = process.env.BLOXITY_API_URL;
      process.env.BLOXITY_API_URL = "http://127.0.0.1:1";
      assert.strictEqual((await verifyToken("good:u1")).status, "down");
      process.env.BLOXITY_API_URL = url;
    });
  });

  describe("database", () => {
    it("adds, and a repeated payment changes nothing", async () => {
      assert.strictEqual(await loadCash("u", "U"), 0);
      assert.strictEqual(await addCash("u", "U", 100, "p1"), 100);
      assert.strictEqual(await addCash("u", "U", 100, "p1"), 100);
      assert.strictEqual(await addCash("u", "U", 50, "p2"), 150);
      assert.strictEqual(await loadCash("u", "U"), 150);
    });
    it("keeps every payment of two tabs, also when both are the first save", async () => {
      await Promise.all(Array.from({ length: 12 }, (_, i) => addCash("u", "U", 10, `p${i}`)));
      assert.strictEqual(cash("u"), 120);
    });
    it("moves a guest's Cash to a new account once, never to a second one or into an old save", async () => {
      await addCash("g", "G", 300, "p");
      const both = await Promise.all([loadCash("a", "A", ["g"]), loadCash("a", "A", ["g"])]);
      assert.deepStrictEqual(both, [300, 300]);
      assert.strictEqual(await loadCash("b", "B", ["g"]), 0);
      assert.strictEqual(await takeFromGuest("g", 10), false);
      assert.strictEqual(await loadCash("g", "G"), 0, "the guest starts again");
      await addCash("g", "G", 40, "p9");
      assert.strictEqual(await loadCash("a", "A", ["g"]), 300);
      assert.deepStrictEqual([cash("a"), cash("g")], [300, 40]);
    });
    it("finishes a move that was interrupted", async () => {
      await addCash("g", "G", 300, "p");
      db.docs.get("g").movedTo = "a";
      assert.strictEqual(await loadCash("a", "A", ["g"]), 300);
    });
  });

  describe("a visit", () => {
    const open = (token?: string | null) => {
      const seat = new Seat(() => {});
      if (token !== undefined) seat.signIn(token);
      return seat;
    };
    it("saves on leaving and shows the total next time", async () => {
      const one = open("good:u");
      one.earn(100);
      one.leave();
      await finishSaves();
      assert.strictEqual(cash("u"), 100);
      const two = open("good:u");
      await until(() => two.status === "ok");
      assert.strictEqual(two.cash, 100);
      two.earn(60);
      assert.strictEqual(two.cash, 160);
      two.leave();
      two.leave();
      const three = open("good:u"); // back before the save arrived
      await until(() => three.status === "ok");
      assert.strictEqual(three.cash, 160);
    });
    it("saves nothing for guests without a token, whatever id they claim", async () => {
      for (const token of [null, "bad", 7, { id: "u" }, "x".repeat(9999)]) {
        const s = open(token as any);
        s.earn(100);
        await until(() => s.status === "guest");
        assert.strictEqual(s.cash, 100);
        s.leave();
      }
      await finishSaves();
      assert.strictEqual(db.docs.size, 0);
    });
    it("gives what was earned before signing in to the account", async () => {
      await addCash("u", "U", 500, "p");
      const s = open(null);
      s.earn(100);
      s.signIn("good:u");
      await until(() => s.status === "ok");
      assert.strictEqual(s.cash, 600);
      await until(() => cash("u") === 600);
    });
    it("moves a guest with a save: all of it to a new account, this visit's to an old one", async () => {
      for (const [id, had, want] of [["fresh", 0, 390], ["old", 1000, 1090]] as const) {
        db.docs.clear();
        await addCash("g", "G", 300, `x${id}`);
        if (had) await addCash(id, "O", had, `y${id}`);
        const s = open("good:g");
        await until(() => s.status === "ok");
        s.earn(70);
        s.signIn("good:g"); // same person again: nothing happens
        s.signIn(`good:${id}:g`);
        s.earn(20);
        await until(() => s.cash === want);
        s.leave();
        await finishSaves();
        assert.strictEqual(cash(id), want);
      }
      assert.strictEqual(cash("g"), 300, "the guest's older Cash stays theirs");
    });
    it("keeps two accounts apart", async () => {
      const s = open("good:a");
      await until(() => s.status === "ok");
      s.earn(100);
      s.signIn("good:b");
      await until(() => s.cash === 0 && s.status === "ok");
      s.earn(30);
      s.signIn(null);
      await until(() => s.status === "guest");
      s.earn(5);
      s.leave();
      await finishSaves();
      assert.deepStrictEqual([cash("a"), cash("b"), db.docs.size], [100, 30, 2]);
    });
    it("survives a database that is away, at the start and in the middle", async () => {
      await addCash("u", "U", 500, "p");
      db.broken = true;
      const s = open("good:u");
      s.earn(100);
      await until(() => s.status === "off");
      assert.strictEqual(cash("u"), 500, "a failed load wipes nothing");
      db.broken = false;
      s.tick();
      await until(() => s.status === "ok");
      assert.strictEqual(s.cash, 600);
      s.earn(10);
      db.broken = true;
      s.leave();
      await sleep(100);
      assert.strictEqual(cash("u"), 600);
      db.broken = false;
      await finishSaves();
      assert.strictEqual(cash("u"), 610);
    });
    it("does not pay twice when the answer to a save got lost", async () => {
      db.loseAnswers = 2;
      const s = open("good:u");
      s.earn(100);
      await until(() => s.status === "off");
      s.earn(1);
      for (let i = 0; i < 4; i++) { s.tick(); await sleep(20); }
      s.leave();
      await finishSaves();
      assert.strictEqual(cash("u"), 101);
    });
    it("asks again when Bloxity was away, and saves what was earned meanwhile", async () => {
      answer = 503;
      const s = open("good:u");
      s.earn(100);
      await until(() => s.status === "off");
      answer = null;
      s.tick();
      await until(() => cash("u") === 100);
      assert.strictEqual(s.status, "ok");
    });
  });

  describe("in a room", () => {
    it("shows saved Cash and the verified name, saves takedowns, and ignores forged amounts", async () => {
      await addCash("u", "U", 500, "p");
      const colyseus = await testServer();
      const room = await colyseus.createRoom<any>("sky", {});
      const c: any = await colyseus.connectTo(room, { name: "Faker", cash: 1e9 });
      for (const t of ["spawn", "hit", "hurt", "bonus", "cash", "down", "flare", "boom", "pop"]) c.onMessage(t, () => {});
      let me: any;
      c.onMessage("me", (m: any) => (me = m));
      await until(() => me);
      assert.deepStrictEqual([me.cash, me.save], [0, ""]);
      c.send("auth", { token: "good:u", cash: 1e9, userId: "victim" });
      await until(() => me.save === "ok" && me.cash === 500);
      await until(() => c.state.pilots.get(c.sessionId).name === "Name u");
      const sim: SkySim = (room as any).sim;
      const mine = sim.pilots.get(c.sessionId);
      sim.takeDown([...sim.pilots.values()].find((p) => p.bot && !p.leader), mine, "guns");
      await until(() => me.cash === 560);
      await c.leave();
      await until(() => cash("u") === 560);
      assert.deepStrictEqual([...db.docs.keys()], ["u"]);
    });
    it("saves everybody when the room is shut down", async () => {
      const colyseus = await testServer();
      const room = await colyseus.createRoom<any>("sky", {});
      const ids = ["s1", "s2", "s3"];
      for (const id of ids) {
        const c: any = await colyseus.connectTo(room, { name: id });
        c.onMessage("*", () => {});
        c.reconnection && (c.reconnection.enabled = false);
        c.send("auth", { token: `good:${id}` });
      }
      const sim: SkySim = (room as any).sim;
      await until(() => ids.every((id) => [...sim.pilots.values()].some((p) => p.account === id)));
      db.delay = 60;
      const bot = [...sim.pilots.values()].find((p) => p.bot && !p.leader);
      for (const id of ids) { bot.alive = true; sim.takeDown(bot, [...sim.pilots.values()].find((p) => p.account === id), "guns"); }
      await (room as any).disconnect(4001);
      await finishSaves();
      assert.deepStrictEqual(ids.map(cash), [60, 60, 60]);
    });
  });
});

describe("farming", () => {
  const down = (sim: SkySim, v: Pilot, by: Pilot) => {
    const was = by.cash;
    v.alive = true;
    sim.takeDown(v, by, "guns");
    return by.cash - was;
  };
  it("the same account in two tabs pays itself nothing", () => {
    const sim = new SkySim(0);
    const a = sim.addPilot("a", "A");
    const b = sim.addPilot("b", "B");
    sim.identify("a", "u", "U");
    sim.identify("b", "u", "U");
    assert.deepStrictEqual([down(sim, b, a), down(sim, sim.pilots.get("b/0"), a)], [0, 0]);
    assert.strictEqual(sim.pilots.get("b/0").name, "U");
  });
  it("leaving and coming back does not reset the repeat limit, for either side", () => {
    const sim = new SkySim(0);
    let a = sim.addPilot("a", "A");
    let b = sim.addPilot("b", "B");
    assert.strictEqual(down(sim, b, a), 100);
    sim.identify("a", "ua", "A");
    sim.identify("b", "ub", "B");
    assert.strictEqual(down(sim, b, a), 50, "signing in does not reset it either");
    sim.removePilot("a");
    a = sim.addPilot("a2", "A");
    sim.identify("a2", "ua", "A");
    assert.strictEqual(down(sim, b, a), 25);
    sim.removePilot("b");
    b = sim.addPilot("b2", "B");
    sim.identify("b2", "ub", "B");
    assert.strictEqual(down(sim, b, a), 0);
    sim.tick += CASH.repeatWindow * TICK_RATE + 1;
    assert.strictEqual(down(sim, b, a), 100);
  });
});
