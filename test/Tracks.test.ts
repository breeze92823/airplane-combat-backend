import assert from "assert";

import { finishSaves, Seat } from "../src/bank.js";
import { __setPlayersForTest } from "../src/db.js";
import { buy, due, openCrate, prestige, readCounts, readSave } from "../src/profile.js";
import { xpFor } from "../src/shared/jets.js";
import { LOG_STEP, LOG_TIERS, logGain, logSet, logTier, MASTERY_TIERS, masteryFor, masteryGain, masteryTier, monthOf, onSale } from "../src/shared/log.js";
import { lookOf, LOOKS } from "../src/shared/looks.js";
import { FakePlayers } from "./fakePlayers.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => unknown) {
  for (const end = Date.now() + 4000; Date.now() < end; await sleep(10)) if (ok()) return;
  assert.fail(`still not: ${ok}`);
}
const month = monthOf(Date.now());

describe("long-term goals", () => {
  afterEach(async () => { await finishSaves(2000); __setPlayersForTest(null); });

  it("every step of every track gives something that exists", () => {
    for (let m = month; m < month + 3; m++) for (let n = 1; n <= LOG_TIERS; n++) {
      const g: any = logGain(m, n);
      assert.ok(g.cash > 0 || g.crates > 0 || lookOf(g.look), `${m} ${n}`);
    }
    for (const j of ["sparrow", "wasp", "bolt", "rhino", "hydra", "ghost", "guardian", "nova"]) {
      for (let n = 1; n <= MASTERY_TIERS; n++) { const g: any = masteryGain(j, n); assert.ok(g.cash > 0 || lookOf(g.look), `${j} ${n}`); }
    }
    assert.deepStrictEqual([masteryTier(0), masteryTier(masteryFor(1)), masteryTier(1e9), logTier(1e9)], [0, 1, 10, 40]);
    assert.strictEqual(new Set(LOOKS.map((l) => l.id)).size, LOOKS.length);
    assert.strictEqual(LOOKS.findIndex((l) => l.kind !== "paint"), LOOKS.filter((l) => l.kind === "paint").length, "paints first");
  });
  it("earned items are not for sale, Flight Log items only in the other months", () => {
    const s = readSave({ cash: 1e6, xp: 1e6 });
    const why = (id: string) => (buy(s, "look", id) as any).why;
    assert.strictEqual(why("p-m-nova"), "unknown");
    assert.strictEqual(why("t-comet"), "unknown");
    const now = LOOKS.find((l: any) => l.earned === "log" && l.set === logSet(month));
    const past = LOOKS.find((l: any) => l.earned === "log" && l.set !== logSet(month));
    assert.deepStrictEqual([why(now.id), why(past.id), onSale(now, month + 1)], ["unknown", undefined, true]);
    for (let i = 0; i < 3000; i++) { const r = (openCrate(readSave({ crates: 1 })) as any).result; assert.ok(!r.look || !(lookOf(r.look) as any).earned); }
  });
  it("pays each step once, in order, and remembers it", async () => {
    const seat = new Seat(() => {});
    seat.signIn(null);
    seat.count(`log.m${month}`, LOG_STEP * 5);
    await until(() => seat.view().paid[`m${month}`] === 5);
    assert.strictEqual(seat.view().crates, 1, "step 5 is a crate");
    const { cash } = seat;
    assert.strictEqual(cash, [1, 2, 3, 4].reduce((n, i) => n + (logGain(month, i) as any).cash, 0));
    seat.count("mastery.wasp", masteryFor(5));
    await until(() => seat.view().paid.wasp === 5);
    assert.ok(seat.view().looks.includes("p-m-wasp"));
    seat.count("mastery.wasp", 1);
    await sleep(50);
    assert.strictEqual(seat.view().paid.wasp, 5);
  });
  it("two tabs cannot get the same step twice", async () => {
    const db = new FakePlayers();
    __setPlayersForTest(db as any);
    db.docs.set("u", { _id: "u", version: 1, cash: 0, xp: 0, mastery: { wasp: masteryFor(2) } });
    const s = readSave(db.docs.get("u"));
    assert.deepStrictEqual(due(s, readCounts(s)).map((d) => d.key), ["paid.wasp"]);
  });
  it("prestige needs level 50, resets level and upgrades, keeps the rest, five times", () => {
    const s = readSave({ cash: 500, xp: xpFor(50), up: { guns: 4 }, jets: ["wasp"] });
    assert.deepStrictEqual((prestige(s) as any).update.$set, { prestige: 1, xp: 0, up: {} });
    assert.strictEqual((prestige(readSave({ xp: xpFor(50) - 1 })) as any).why, "level");
    assert.strictEqual((prestige(readSave({ xp: 1e9, prestige: 5 })) as any).why, "max");
  });
});
