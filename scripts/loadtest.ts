// npm run loadtest: a full room of scripted clients (in their own process) against a real server.
// Prints the simulation step time, the event loop delay and the bandwidth per player.
import { fork } from "node:child_process";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const PORT = 2599;
const PLAYERS = 5;
const SECONDS = 20;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (process.argv[2] === "clients") {
  const { Client } = await import("@colyseus/sdk");
  let down = 0, up = 0, patches = 0;
  const rooms: any[] = [];
  for (let i = 0; i < PLAYERS; i++) {
    const room: any = await new Client(`ws://localhost:${PORT}`).joinOrCreate("sky", { name: `Load ${i}` });
    for (const t of ["me", "spawn", "hit", "hurt", "bonus", "cash", "down", "flare", "boom"]) room.onMessage(t, () => {});
    const ws = room.connection.transport.ws;
    const onmessage = ws.onmessage;
    ws.onmessage = (e: any) => { down += e.data.byteLength ?? e.data.length; patches++; onmessage(e); };
    const send = ws.send.bind(ws);
    ws.send = (d: any) => { up += d.byteLength ?? d.length; send(d); };
    rooms.push(room);
  }
  down = up = patches = 0;
  const t0 = Date.now();
  let seq = 0;
  const timer = setInterval(() => {
    while (seq < ((Date.now() - t0) / 1000) * 30) {
      seq++;
      rooms.forEach((r, i) => r.send("input", {
        seq, aimYaw: Math.sin(seq / 90 + i) * 3, aimPitch: 0.15 * Math.sin(seq / 50 + i), throttle: Math.sign(Math.sin(seq / 70 + i)),
        roll: seq % 90 === 0 ? 1 : 0, buttons: seq % 60 < 30 ? 1 : 0, view: 0,
      }));
    }
  }, 10);
  await wait(SECONDS * 1000);
  clearInterval(timer);
  const per = (n: number) => (n / SECONDS / PLAYERS / 1024).toFixed(1);
  console.log(`per player: ${per(down)} KB/s down, ${per(up)} KB/s up, ${(patches / SECONDS / PLAYERS).toFixed(0)} messages/s, rooms: ${new Set(rooms.map((r) => r.roomId)).size}`);
  process.exit(0);
} else {
  process.env.PORT = String(PORT);
  const { listen } = await import("@colyseus/tools");
  const { SkySim } = await import("../src/sim/world.js");
  const { SkyRoom } = await import("../src/rooms/SkyRoom.js");
  const times: number[] = [];
  const time = (proto: any, name: string, into: number[]) => {
    const f = proto[name];
    proto[name] = function (...a: unknown[]) { const t = performance.now(); const r = f.apply(this, a); into.push(performance.now() - t); return r; };
  };
  time(SkySim.prototype, "step", times);
  const copies: number[] = [];
  time(SkyRoom.prototype, "onBeforePatch", copies);
  await listen((await import("../src/app.config.js")).default);
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const child = fork(fileURLToPath(import.meta.url), ["clients"], { execArgv: process.execArgv });
  await wait(3000);
  delay.enable();
  times.length = copies.length = 0;
  const cpu = process.cpuUsage();
  const t0 = performance.now();
  child.on("exit", () => {
    const used = process.cpuUsage(cpu);
    const stat = (a: number[]) => { a.sort((x, y) => x - y); return `mean ${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(3)} ms, p99 ${a[Math.floor(a.length * 0.99)].toFixed(3)} ms`; };
    console.log(`simulation step (${times.length}): ${stat(times)} (budget 33 ms)`);
    console.log(`state copy (${copies.length}): ${stat(copies)}`);
    console.log(`server CPU: ${((used.user + used.system) / 10 / (performance.now() - t0)).toFixed(1)}% of one core; event loop delay p99 ${(delay.percentile(99) / 1e6).toFixed(1)} ms`);
    process.exit(0);
  });
}
