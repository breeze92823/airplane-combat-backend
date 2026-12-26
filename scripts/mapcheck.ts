// How flyable the map is: free share of every stunt gate, take-offs, and bot fights. `npx tsx scripts/mapcheck.ts [seed...]`
import { BASE, GROUND, JET_RADIUS, TICK_RATE, BTN } from "../src/shared/tuning.js";
import { CORAL_ISLES as map } from "../src/shared/map.js";
import { createFlight, stepFlight } from "../src/shared/flight.js";
import { mulberry32 } from "../src/shared/math.js";
import { SkySim } from "../src/sim/world.js";

const seeds = process.argv.slice(2).map(Number);
if (!seeds.length) {
  for (const r of map.routes) for (const g of r.gates) {
    let free = 0, all = 0;
    for (let ring = 0; ring <= 4; ring++) for (let k = 0; k < 16; k++) for (const along of [-60, -30, 0, 30, 60]) {
      const a = (k / 16) * Math.PI * 2, q = (ring / 4) * g.r * 0.85;
      const side = Math.cos(a) * q, up = Math.sin(a) * q;
      const x = g.x + Math.cos(g.yaw) * side + Math.sin(g.yaw) * along, z = g.z - Math.sin(g.yaw) * side + Math.cos(g.yaw) * along;
      all++;
      if (g.y + up < 5 || !map.hits(x, g.y + up, z, JET_RADIUS)) free++;
    }
    console.log(`${r.id.padEnd(12)} ${g.x},${g.z}  free ${((free / all) * 100).toFixed(0)} %`);
  }
  for (const b of map.bases) {
    const s = createFlight(b.park.x, BASE.parkY, b.park.z, b.yaw, 0, GROUND.PARKED, b.index);
    let clear = 0;
    for (let t = 0; t < TICK_RATE * 20; t++) {
      stepFlight(s, { seq: 0, aimYaw: b.yaw, aimPitch: 0.12, throttle: 0, roll: 0, buttons: t ? 0 : BTN.LAUNCH, view: 0 });
      if (!s.ground && map.hits(s.x, s.y, s.z, JET_RADIUS)) break;
      clear = t / TICK_RATE;
    }
    console.log(`base ${b.index}: straight ahead after take-off clear for ${clear.toFixed(1)} s`);
  }
}
for (const seed of seeds) {
  const sim = new SkySim(5, mulberry32(seed));
  const downs: Record<string, number> = {};
  const human = sim.addPilot("idle", "Idle");
  void human;
  const t0 = performance.now();
  const n = TICK_RATE * 180;
  for (let t = 0; t < n; t++) {
    sim.step();
    for (const e of sim.events) if (e.type === "down") { const k = e.data.weapon === "crash" ? (e.data.by ? "crash-hunted" : "crash-alone") : (e.data.weapon as string); downs[k] = (downs[k] ?? 0) + 1; }
    sim.events.length = 0;
  }
  console.log(`seed ${seed}: ${JSON.stringify(downs)}  ${((performance.now() - t0) / n).toFixed(3)} ms per step`);
}
