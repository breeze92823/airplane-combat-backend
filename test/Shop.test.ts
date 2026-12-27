import assert from "assert";
import { createServer, type Server } from "node:http";

import { finishSaves, Seat } from "../src/bank.js";
import { utcDay } from "../src/daily.js";
import { __setPlayersForTest } from "../src/db.js";
import { due, missions, openCrate, readCounts, readSave } from "../src/profile.js";
import { DAILY_CASH, dailyGoals, WEEKLY } from "../src/shared/goals.js";
import { JETS, upgradePrice, xpFor } from "../src/shared/jets.js";
import { CRATE, LOOKS } from "../src/shared/looks.js";
import { FakePlayers } from "./fakePlayers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown) {
  for (const end = Date.now() + 4000; Date.now() < end; await sleep(10)) if (ok()) return;
  assert.fail(`still not: ${ok}`);
}
let api: Server;
let db: FakePlayers;
const why = (o: any) => (o.ok ? "ok" : o.why);

describe("hangar shop", () => {
  let was: string;
  before(async () => {
    api = createServer((req, res) => res.end(JSON.stringify({ user: { _id: (req.headers.authorization ?? "").split(":")[1], username: "U" } })));
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    was = process.env.BLOXITY_API_URL;
    process.env.BLOXITY_API_URL = `http://127.0.0.1:${(api.address() as any).port}`;
  });
  after(() => {
    api.close();
    if (was === undefined) delete process.env.BLOXITY_API_URL;
    else process.env.BLOXITY_API_URL = was;
    __setPlayersForTest(null);
  });
  beforeEach(() => __setPlayersForTest((db = new FakePlayers()) as any));
  afterEach(async () => { db.broken = false; await finishSaves(3000); });
  const rich = (id = "u", more = {}) => db.docs.set(id, { _id: id, version: 1, cash: 5000, xp: xpFor(4), ...more });
  const enter = async (id = "u") => {
    const s = new Seat(() => {});
    s.signIn(`good:${id}`);
    await until(() => s.status === "ok");
    return s;
  };

  it("sells a jet once, for the server's price, at the right level", async () => {
    rich();
    const s = await enter();
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "jet", id: "wasp", price: 1, cash: 1e9 })), "ok");
    assert.deepStrictEqual([s.cash, s.view().jet, db.docs.get("u").cash], [3800, "wasp", 3800]);
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "jet", id: "wasp" })), "owned");
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "jet", id: "bolt" })), "level");
    assert.strictEqual(why(await s.ask({ do: "wear", kind: "jet", id: "nova" })), "not yours");
    for (const bad of [null, 5, {}, { do: "buy" }, { do: "buy", kind: "jet", id: "__proto__" }, { do: "buy", kind: "upgrade", id: "constructor" }, { do: "wear", kind: "title", id: { $ne: 1 } }, { do: "daily", id: "0" }]) {
      assert.ok(why(await s.ask(bad)) !== "ok", JSON.stringify(bad));
    }
    assert.strictEqual(s.cash, 3800);
  });
  it("does not sell twice to two tabs at the same moment, nor below zero", async () => {
    rich("u", { cash: 1500 });
    const [a, b] = [await enter(), await enter()];
    const got = await Promise.all([a.ask({ do: "buy", kind: "jet", id: "wasp" }), b.ask({ do: "buy", kind: "jet", id: "wasp" })]);
    assert.deepStrictEqual(got.map(why).sort(), ["ok", "owned"]);
    assert.deepStrictEqual([db.docs.get("u").cash, db.docs.get("u").jets], [300, ["wasp"]]);
    assert.strictEqual(why(await a.ask({ do: "buy", kind: "upgrade", id: "guns" })), "cash");
  });
  it("Cash from the fight can be spent at once, and upgrades cost more each time", async () => {
    const s = await enter("new");
    s.earn(upgradePrice(0) + upgradePrice(1));
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "upgrade", id: "guns" })), "ok");
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "upgrade", id: "guns" })), "ok");
    assert.deepStrictEqual([s.cash, db.docs.get("new").cash, s.view().up.guns], [0, 0, 2]);
    assert.strictEqual(s.xp, 980, "spending does not cost XP");
  });
  it("knows what happened when the answer to a purchase got lost", async () => {
    rich();
    const s = await enter();
    db.loseAnswers = 1;
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "jet", id: "wasp" })), "offline");
    s.tick();
    await until(() => s.status === "ok");
    assert.deepStrictEqual([s.cash, s.view().jets], [3800, ["sparrow", "wasp"]]);
  });
  it("lets guests shop in memory, and gives it all back when they sign in", async () => {
    const s = new Seat(() => {});
    s.signIn(null);
    s.earn(1500);
    assert.strictEqual(why(await s.ask({ do: "buy", kind: "jet", id: "wasp" })), "ok");
    assert.deepStrictEqual([s.cash, s.view().jet, db.docs.size], [300, "wasp", 0]);
    s.signIn("good:u");
    await until(() => s.status === "ok");
    assert.deepStrictEqual([s.cash, s.view().jets], [1500, ["sparrow"]]);
  });
  it("pays a mission once, saves progress, and gives a crate for all three", async () => {
    const goals = dailyGoals(utcDay());
    const paid: string[] = [];
    const s = new Seat(() => {}, () => {}, (t) => paid.push(t));
    s.signIn("good:u");
    await until(() => s.status === "ok");
    s.count(goals[0].stat, goals[0].n - 1);
    s.leave();
    await finishSaves();
    const two = new Seat(() => {}, () => {}, (t) => paid.push(t));
    two.signIn("good:u");
    await until(() => two.status === "ok");
    assert.strictEqual(two.view().missions.daily[0].have, goals[0].n - 1);
    two.count(goals[0].stat);
    await until(() => two.cash === goals[0].cash);
    two.count(goals[0].stat, 9);
    two.count(goals[1].stat, goals[1].n);
    two.count(goals[2].stat, goals[2].n);
    await until(() => two.view().crates === 1);
    const sum = goals.reduce((n, g) => n + g.cash, 0);
    assert.ok(two.cash >= sum && paid.length >= 4);
    const { cash } = two;
    assert.strictEqual(why(await two.ask({ do: "crate" })), "ok");
    assert.ok(two.cash > cash || two.view().looks.length === 1);
    assert.strictEqual(why(await two.ask({ do: "crate" })), "none");
  });
  it("swaps one daily mission a day", async () => {
    const s = await enter();
    const before = s.view().missions.daily.map((m) => m.text);
    assert.strictEqual(why(await s.ask({ do: "swap", id: 1 })), "ok");
    const after = s.view().missions.daily.map((m) => m.text);
    assert.deepStrictEqual(after.map((t, i) => t === before[i]), [true, false, true]);
    assert.strictEqual(why(await s.ask({ do: "swap", id: 0 })), "used");
  });
  it("gives the daily reward once, also to two tabs", async () => {
    const [a, b] = [await enter(), await enter()];
    const got = await Promise.all([a.ask({ do: "daily", id: 0 }), b.ask({ do: "daily", id: 0 })]);
    assert.deepStrictEqual(got.map(why).sort(), ["ok", "owned"]);
    assert.strictEqual(db.docs.get("u").cash, DAILY_CASH[0]);
    assert.strictEqual(why(await a.ask({ do: "daily", id: 1 })), "owned");
  });
  it("crates keep to the chances they show", () => {
    assert.ok(Math.abs(CRATE.reduce((n, c) => n + c.chance, 0) - 1) < 1e-9);
    const s = readSave({ crates: 1 });
    let looks = 0;
    for (let i = 0; i < 20000; i++) if ((openCrate(s) as any).result.look) looks++;
    assert.ok(Math.abs(looks / 20000 - 0.1) < 0.01, `${looks}`);
  });
  it("reads old and broken saves", () => {
    const s = readSave({ cash: 1.5, jets: ["nova", "nope", 3], jet: "wasp", up: { guns: 99 }, look: { paint: "p-gold" }, looks: null } as any);
    assert.deepStrictEqual([s.cash, s.jets, s.jet, s.up.guns, s.look.paint], [0, ["sparrow", "nova"], "sparrow", 10, ""]);
    assert.deepStrictEqual(due(s, readCounts({ counts: "x" } as any)), []);
    assert.strictEqual(missions(s, readCounts({})).weekly.length, WEEKLY.length);
    assert.strictEqual(new Set([...LOOKS, ...JETS].map((x) => x.id)).size, LOOKS.length + JETS.length);
  });
});
