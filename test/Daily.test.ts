import assert from "assert";

import { DAILY_DAYS } from "../src/constants.js";
import { claimDaily, readDaily, rollDaily } from "../src/daily.js";

describe("daily reward rules", () => {
  it("unlocks one day per new UTC day and starts over once every day is claimed", () => {
    const s = readDaily(null);
    assert.ok(rollDaily(s, 100));
    assert.deepStrictEqual(s, { day: 1, last: 100, claimed: [] });
    assert.ok(!rollDaily(s, 100), "once per day");
    assert.ok(rollDaily(s, 105), "days need not be consecutive");
    assert.strictEqual(s.day, 2);
    for (let d = 106; d < 120; d++) rollDaily(s, d);
    assert.strictEqual(s.day, DAILY_DAYS, "capped while days are unclaimed");
    for (let i = 0; i < DAILY_DAYS; i++) assert.ok(claimDaily(s, i));
    assert.ok(rollDaily(s, 120));
    assert.deepStrictEqual(s, { day: 1, last: 120, claimed: [] });
  });

  it("only claims unlocked, unclaimed days and bounds a stored state", () => {
    const s = readDaily({ dailyDay: 2, dailyLast: 7, dailyClaimed: [0, 0, 5, -1, 1.5] as number[] });
    assert.deepStrictEqual(s.claimed, [0]);
    assert.ok(!claimDaily(s, 0), "already claimed");
    assert.ok(!claimDaily(s, 2), "not unlocked yet");
    assert.ok(!claimDaily(s, "1"));
    assert.ok(claimDaily(s, 1));
    assert.ok(!rollDaily(s, 6), "a clock going back unlocks nothing");
    assert.strictEqual(readDaily({ dailyDay: 99 }).day, DAILY_DAYS);
  });
});
