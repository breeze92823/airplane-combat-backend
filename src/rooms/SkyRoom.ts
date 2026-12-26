import { Room, Client } from "colyseus";

import { NAME_MAX, MESSAGES_PER_SECOND, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { drawnRoll, packFlight } from "../shared/flight.js";
import { MISSILE, PATCH_MS, STEP } from "../shared/tuning.js";
import { SkySim, type Pilot } from "../sim/world.js";
import { FLAG, MissileState, PilotState, SkyState } from "./schema/SkyState.js";

// Display name only: letters stay, control characters and markup go.
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "Pilot";
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f<>]/g, "").trim().slice(0, NAME_MAX) || "Pilot";
}

/**
 * The one room, joined with joinOrCreate("sky", { name, touch }). It simulates the fight (sim/world.ts)
 * at 30 Hz and sends state at 20 Hz. Clients send inputs and nothing else.
 *
 * Client -> server: `input` { seq, aimYaw, aimPitch, throttle, roll, buttons, view }.
 * Server -> client: `me` (private, every patch: see sendMe), and the sim's events, private or to all:
 * spawn, hit, hurt, bonus, cash | down, flare, boom, pop.
 */
export class SkyRoom extends Room<{ state: SkyState }> {
  state = new SkyState();
  maxClients = ROOM_MAX_CLIENTS;
  patchRate = PATCH_MS;
  maxMessagesPerSecond = MESSAGES_PER_SECOND;

  sim = new SkySim(process.env.BOT_FILL ? Number(process.env.BOT_FILL) : undefined);
  private owed = 0; // ms of simulation still to run
  private lives = new Map<string, number>(); // pilot id -> spawn count

  messages = {
    input: (client: Client, msg: unknown) => {
      this.sim.pushInput(client.sessionId, msg);
    },
  };

  onCreate() {
    // Fixed steps from a measured clock; a long stall is dropped, not replayed.
    this.setSimulationInterval((ms) => {
      this.owed = Math.min(this.owed + ms, 250);
      while (this.owed >= STEP * 1000) {
        this.owed -= STEP * 1000;
        this.sim.step();
      }
      this.flushEvents();
    }, 1000 / 60);
  }

  // Verified Bloxity identity arrives in Phase 2. Until then nobody has an account here: the id is
  // this server's own session id, and any userId a client sends is ignored.
  onJoin(client: Client, options?: { name?: unknown; touch?: unknown }) {
    this.sim.addPilot(client.sessionId, cleanName(options?.name), { touch: options?.touch === true });
    // The state itself only changes right before a patch (onBeforePatch): a newcomer would otherwise be
    // sent changes to a bot that left before they knew it.
  }

  // An unexpected disconnect keeps the seat; the autopilot flies meanwhile.
  onDrop(client: Client) {
    this.allowReconnection(client, RECONNECT_SECONDS).catch(() => {});
  }

  onLeave(client: Client) {
    this.sim.removePilot(client.sessionId);
  }

  onBeforePatch() {
    this.sync();
    for (const c of this.clients) this.sendMe(c);
  }

  private flushEvents() {
    const events = this.sim.events;
    if (!events.length) return;
    for (const e of events) {
      if (e.type === "spawn") this.lives.set(e.to, (this.lives.get(e.to) ?? 0) + 1);
      if (!e.to) this.broadcast(e.type, e.data);
      else this.clients.find((c) => c.sessionId === e.to)?.send(e.type, e.data);
    }
    events.length = 0;
  }

  // Copies the simulation into the synced state.
  private sync() {
    const { sim, state } = this;
    state.tick = sim.tick;
    let targets = 0;
    sim.targets.forEach((t, i) => { if (t.health > 0) targets |= 1 << i; });
    state.targets = targets >>> 0;
    for (const id of [...state.pilots.keys()]) if (!sim.pilots.has(id)) state.pilots.delete(id);
    for (const p of sim.pilots.values()) {
      let o = state.pilots.get(p.id);
      if (!o) {
        o = new PilotState();
        o.name = p.name;
        o.bot = !!p.bot && !p.leader;
        o.leader = p.leader;
        o.base = p.base;
        o.paint = p.base; // jets wear the colour of their base
        state.pilots.set(p.id, o);
      }
      const s = p.s;
      o.x = s.x;
      o.y = s.y;
      o.z = s.z;
      o.yaw = s.yaw;
      o.pitch = s.pitch;
      o.roll = drawnRoll(s);
      o.speed = s.speed;
      o.flags =
        (p.alive ? FLAG.ALIVE : 0) | (p.firing ? FLAG.FIRING : 0) | (p.boosting ? FLAG.BOOSTING : 0) |
        (p.protect > 0 || sim.safe(p) ? FLAG.PROTECTED : 0) | (p.alive && p.input.throttle < 0 ? FLAG.BRAKING : 0) |
        (p.alive && p.s.ground ? FLAG.GROUND : 0);
      o.hp = Math.max(0, Math.ceil(p.hp));
      o.score = p.score;
      o.kills = p.kills;
      o.deaths = p.deaths;
      o.streak = p.streak;
      o.life = this.lives.get(p.id) ?? 0;
    }
    for (const id of [...state.missiles.keys()]) if (!sim.missiles.has(id)) state.missiles.delete(id);
    for (const m of sim.missiles.values()) {
      let o = state.missiles.get(m.id);
      if (!o) {
        o = new MissileState();
        o.owner = m.owner;
        state.missiles.set(m.id, o);
      }
      o.target = m.target;
      o.x = m.x;
      o.y = m.y;
      o.z = m.z;
      o.yaw = m.yaw;
      o.pitch = m.pitch;
    }
  }

  // The owner's exact flight state (to reconcile the prediction with) and private numbers.
  private sendMe(client: Client) {
    const p: Pilot | undefined = this.sim.pilots.get(client.sessionId);
    if (!p) return;
    let warn = 0; // 1 = someone is locking on, 2 = a missile is coming
    for (const o of this.sim.pilots.values()) if (o.lockId === p.id && o.lockT > 0.3) warn = 1;
    for (const m of this.sim.missiles.values()) if (m.target === p.id) warn = 2;
    client.send("me", {
      tick: this.sim.tick,
      ack: p.ack,
      life: this.lives.get(p.id) ?? 0,
      alive: p.alive,
      s: packFlight(p.s),
      hp: p.hp,
      protect: p.protect,
      respawn: p.respawnIn,
      missiles: p.missiles,
      reload: p.reloads.length ? 1 - Math.min(...p.reloads) / MISSILE.reload : 1,
      flare: p.flareIn,
      lock: p.lockId,
      lockT: p.lockT / MISSILE.lockTime,
      warn,
      nemesis: p.nemesis,
      cash: p.cash,
      // Seconds until each duplicate is back, 0 = here.
      wings: [...this.sim.pilots.values()].filter((o) => o.leader === p.id).map((o) => (o.alive ? 0 : o.respawnIn)),
    });
  }
}
