import assert from "assert";
import { createServer, type Server } from "node:http";

import { finishSaves, Seat } from "../src/bank.js";
import { __setPlayersForTest } from "../src/db.js";
import { __resetPlatformForTest, award, BOARDS, checkRibbons, flushPlatform, report, RIBBONS, ribbonsOf, score, VIDEO_ITEMS, videoItems, watched } from "../src/platform.js";
import { readSave, videoStep } from "../src/profile.js";
import { mulberry32 } from "../src/shared/math.js";
import { SkySim } from "../src/sim/world.js";
import { FakePlayers } from "./fakePlayers.js";

const KEYS = ["BLOXITY_API_URL", "BLOXITY_REPORT_TOKEN", "BLOXITY_GAME_ID"];
let api: Server;
let asked: { path: string; auth?: string; body: any }[] = [];
let status = 200;
let answer: (path: string, body: any) => object = () => ({});
const old: Record<string, string> = {};
const to = (part: string) => asked.filter((a) => a.path.includes(part));

describe("what Bloxity is told", () => {
  before(async () => {
    api = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const body = raw ? JSON.parse(raw) : null;
        asked.push({ path: req.url, auth: req.headers.authorization, body });
        res.statusCode = status;
        res.end(JSON.stringify(answer(req.url, body)));
      });
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
    for (const k of KEYS) old[k] = process.env[k];
  });
  after(() => {
    api.close();
    for (const k of KEYS) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
    __setPlayersForTest(null);
  });
  beforeEach(() => {
    __resetPlatformForTest();
    asked = [];
    status = 200;
    answer = () => ({});
    process.env.BLOXITY_API_URL = `http://127.0.0.1:${(api.address() as any).port}`;
    process.env.BLOXITY_REPORT_TOKEN = "secret";
    process.env.BLOXITY_GAME_ID = "airplane-combat";
  });

  it("nothing at all without the hosting's token", async () => {
    delete process.env.BLOXITY_REPORT_TOKEN;
    score("takedowns", "u", 1);
    report("u", readSave(null));
    await ribbonsOf("u", readSave(null));
    await flushPlatform();
    assert.strictEqual(asked.length, 0);
  });
  it("scores in batches: sums added up, bests kept, nonsense left out", async () => {
    for (const n of [1, 1, 1]) score("takedowns", "u", n);
    for (const n of [300, 900, 500]) score("round-score", "u", n);
    for (const n of [NaN, -5, 1.5, 0]) score("streak", "u", n);
    score("streak", "", 5);
    await flushPlatform();
    const [{ body, auth }] = to("/v1/leaderboards/hosted/airplane-combat/report");
    assert.strictEqual(auth, "Bearer secret");
    assert.deepStrictEqual(body.scores, [{ board: "takedowns", userId: "legion_u", score: 3 }, { board: "round-score", userId: "legion_u", score: 900 }]);
    assert.deepStrictEqual(body.boards, BOARDS);
  });
  it("stops asking when it is refused", async () => {
    status = 403;
    score("streak", "u", 4);
    await flushPlatform();
    score("streak", "u", 5);
    await flushPlatform();
    assert.strictEqual(to("leaderboards").length, 1);
  });
  it("profile stats from the save", async () => {
    report("u", readSave({ xp: 0, wins: 3, downs: 7, streak: 5, jets: ["wasp"] }));
    await flushPlatform();
    assert.deepStrictEqual(to("/v1/games/airplane-combat/stats")[0].body.players, [{ userId: "legion_u", stats: { pilot_level: 1, wins: 3, takedowns: 7, best_streak: 5, jets_owned: 2, bosses_beaten: 0 } }]);
  });
  it("ribbons once, old players too, again after a failure", async () => {
    answer = (p) => (p.endsWith("/owned") ? { owned: { u: ["first-flight"] } } : {});
    const s = readSave({ wins: 1 });
    award("u", "first-blood");
    await ribbonsOf("u", s);
    award("u", "first-blood");
    award("u", "first-blood");
    status = 500;
    await flushPlatform();
    status = 200;
    await flushPlatform();
    checkRibbons("u", s);
    await flushPlatform();
    const sent = to("/award").map((a) => a.body.awards.map((x: any) => `${x.userId}:${x.key}`));
    assert.deepStrictEqual(sent, [["legion_u:top-gun", "legion_u:first-blood"], ["legion_u:top-gun", "legion_u:first-blood"]]);
    for (const r of RIBBONS) assert.match(r.key, /^[a-z0-9_-]{1,50}$/);
  });
  it("a video counts only when Bloxity confirms it, for this use and this player", async () => {
    answer = (_, b) => ({ valid: b.rewardToken === "good", placement: "revive", userId: "u" });
    assert.deepStrictEqual(await Promise.all([watched("good", "revive", "u"), watched("bad", "revive", "u"), watched("good", "item-supply-crate", "u"), watched("good", "revive", "someone"), watched("good", "revive", ""), watched({ $ne: 1 }, "revive", "u")]), [true, false, false, false, true, false]);
    status = 500;
    assert.strictEqual(await watched("good", "revive", "u"), false);
  });
  it("video items: progress is saved, the last video gives the item in the same step", async () => {
    let s: any = readSave({ version: 1 } as any);
    assert.deepStrictEqual((videoStep(s, "supply-crate", 2) as any).update, { $set: { "videos.supply-crate": 1 } });
    s = readSave({ videos: { "supply-crate": 1 }, version: 1 } as any);
    assert.deepStrictEqual((videoStep(s, "supply-crate", 2) as any).update, { $set: { "videos.supply-crate": 0 }, $inc: { crates: 1 } });
    s = readSave({ videos: { "comet-trail": 3 } });
    assert.deepStrictEqual((videoStep(s, "comet-trail", 2) as any).update.$push, { looks: "t-comet" }, "an admin lowered the count");
    assert.deepStrictEqual(videoStep(readSave({ looks: ["t-comet"] }), "comet-trail", 4), { why: "owned" });
    assert.deepStrictEqual(videoItems().map((v) => v.id), VIDEO_ITEMS.map((v) => v.id));
    const db = new FakePlayers();
    __setPlayersForTest(db as any);
    const seat = new Seat(() => {});
    assert.strictEqual(seat.multiplier, 1);
    await seat.watched("cash-boost", 1);
    assert.strictEqual(seat.multiplier, 2);
    seat.leave();
    await finishSaves();
  });
  it("a revive brings the pilot back in the air near the place, with the streak", () => {
    const sim = new SkySim(0, mulberry32(3), 0);
    const p = sim.addPilot("a", "A", { manual: true });
    Object.assign(p.s, { x: 0, y: 60, z: 0, ground: 0 }); // over the volcano
    p.streak = 4;
    sim.takeDown(p, undefined, "crash");
    p.revive = true;
    sim.step();
    assert.deepStrictEqual([p.alive, p.streak, p.revive, p.revives, p.s.ground], [true, 4, false, 1, 0]);
    assert.ok(p.protect > 2.5 && !sim.map.hits(p.s.x, p.s.y, p.s.z, 20, 0));
    for (let i = 0; i < 60; i++) sim.step();
    assert.ok(p.alive);
  });
});
