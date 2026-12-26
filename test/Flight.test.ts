import assert from "assert";
import { existsSync, readdirSync, readFileSync } from "fs";

import { cleanInput, createFlight, packFlight, stepFlight } from "../src/shared/flight.js";
import { CORAL_ISLES } from "../src/shared/map.js";

// The same file is tested in the client repo (test/shared.test.mjs): the two cannot drift apart.
const vectors = JSON.parse(readFileSync("test/flight-vectors.json", "utf8"));

describe("flight model", () => {
  for (const c of vectors.flight) {
    it(`matches the shared vectors: ${c.name}`, () => {
      const [x, y, z, yaw, pitch, ground, home] = c.start;
      const s = createFlight(x, y, z, yaw, pitch, ground, home);
      let shots = 0;
      for (const [n, input] of c.runs) for (let i = 0; i < n; i++) if (stepFlight(s, { ...vectors.idle, ...input })) shots++;
      assert.strictEqual(shots, c.shots);
      packFlight(s).forEach((v: number, i: number) => assert.ok(Math.abs(v - c.end[i]) < 1e-6, `field ${i}: ${v} vs ${c.end[i]}`));
    });
  }

  it("matches the shared terrain heights", () => {
    for (const [x, z, h] of vectors.heights) assert.ok(Math.abs(CORAL_ISLES.heightAt(x, z) - h) < 1e-6);
  });

  it("is the same code as the client's", function () {
    const client = "../Jet-clash/src/shared";
    if (!existsSync(client)) return this.skip(); // CI has only this repo
    for (const f of readdirSync("src/shared")) assert.strictEqual(readFileSync(`src/shared/${f}`, "utf8"), readFileSync(`${client}/${f}`, "utf8"), f);
  });

  it("drops malformed inputs and clamps wild ones", () => {
    const ok = { seq: 1, aimYaw: 0, aimPitch: 0, throttle: 0, roll: 0, buttons: 0 };
    for (const bad of [null, 5, "x", {}, { ...ok, seq: -1 }, { ...ok, seq: 1.5 }, { ...ok, aimYaw: NaN }, { ...ok, aimPitch: Infinity }, { ...ok, throttle: "1" }, { ...ok, buttons: 0.5 }, { ...ok, buttons: undefined }]) {
      assert.strictEqual(cleanInput(bad), null);
    }
    const c = cleanInput({ ...ok, aimYaw: 1e6, aimPitch: 99, throttle: 50, roll: -7, buttons: 0xffff, view: "x" });
    assert.ok(Math.abs(c.aimYaw) <= Math.PI + 1e-9 && c.aimPitch < 1.4);
    assert.deepStrictEqual([c.throttle, c.roll, c.buttons, c.view], [1, -1, 31, 0]);
  });
});
