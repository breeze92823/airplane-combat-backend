import { packWounds } from "../shared/damage.js";
import { Room, Client } from "colyseus";

import { NAME_MAX, MESSAGES_PER_SECOND, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { Seat } from "../bank.js";
import { award, checkRibbons, forget, report, revives, ribbonsOf, score, videoItems, watched } from "../platform.js";
import { JETS, levelOf } from "../shared/jets.js";
import { monthOf } from "../shared/log.js";
import { LOOK_KINDS, lookIndex } from "../shared/looks.js";
import { knobValues, onKnobsChange } from "../events.js";
import { mapOfRound } from "../shared/maps.js";
import { drawnRoll, packFlight } from "../shared/flight.js";
import { MISSILE, PATCH_MS, ROUND, STEP } from "../shared/tuning.js";
import { SkySim, type Pilot, type SimEvent } from "../sim/world.js";
import { FLAG, MissileState, PilotState, SkyState } from "./schema/SkyState.js";

const UNTOUCHED = 150; // s in the air a round needs for the Untouchable ribbon
const RESET_GAP = 3; // s between two resets of one player
const SEAT_TICK_MS = 10_000; // how often accounts and saves that failed are tried again

// Display name only: letters stay, control characters and markup go.
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "Pilot";
  return raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f<>]/g, "").trim().slice(0, NAME_MAX) || "Pilot";
}

/**
 * The one room, joined with joinOrCreate("sky", { name, touch }). It simulates the fight (sim/world.ts)
 * at 30 Hz and sends state at 20 Hz. Clients send inputs and who they are, nothing else.
 *
 * Client -> server: `input` { seq, aimYaw, aimPitch, throttle, roll, buttons, view },
 * `respawn` (the Respawn button), `reset` (the portal's Reset Character), `hold` { on } (an ad covers the screen),
 * `auth` { token } (Bloxity token, or null = signed out; checked in bank.ts).
 * Server -> client: `me` (private, every patch: see sendMe), and the sim's events, private or to all:
 * spawn, hit, hurt, bonus, cash, earned | down, flare, boom, pop, results, round.
 */
export class SkyRoom extends Room<{ state: SkyState }> {
  state = new SkyState();
  maxClients = ROOM_MAX_CLIENTS;
  patchRate = PATCH_MS;
  maxMessagesPerSecond = MESSAGES_PER_SECOND;

  sim = new SkySim(process.env.BOT_FILL ? Number(process.env.BOT_FILL) : undefined);
  private owed = 0; // ms of simulation still to run
  private seats = new Map<string, Seat>(); // session id -> account and Cash
  private resets = new Map<string, number>(); // session id -> sim time
  private looks = new Map<string, Record<string, string>>(); // session id -> cosmetics worn, by kind
  private counted = new Map<string, number>(); // session id -> score already counted for mastery
  private doubles = new Map<string, number>(); // session id -> Cash of the last round, to double for a video
  private routes = new Map<string, Set<string>>(); // session id -> stunt routes flown
  private lives = new Map<string, number>(); // pilot id -> spawn count

  messages = {
    input: (client: Client, msg: unknown) => {
      this.sim.pushInput(client.sessionId, msg);
    },
    respawn: (client: Client) => this.sim.askRespawn(client.sessionId),
    reset: (client: Client) => {
      const now = this.sim.time;
      if (now - (this.resets.get(client.sessionId) ?? -99) < RESET_GAP) return;
      this.resets.set(client.sessionId, now);
      this.sim.reset(client.sessionId);
    },
    hold: (client: Client, msg: unknown) => this.sim.hold(client.sessionId, (msg as { on?: unknown } | null)?.on === true),
    shop: async (client: Client, msg: unknown) => {
      const seat = this.seats.get(client.sessionId);
      if (!seat) return;
      const m = msg as { do?: unknown; kind?: unknown; id?: unknown } | null;
      const out = await seat.ask(msg);
      if (this.seats.get(client.sessionId) === seat) client.send("shop", { ...out, do: m?.do, kind: m?.kind, id: m?.id });
    },
    // Videos: the token is checked with Bloxity, what it is worth is decided here.
    revive: async (client: Client, msg: unknown) => {
      const p = this.sim.pilots.get(client.sessionId);
      const seat = this.seats.get(client.sessionId);
      if (!p || !seat || p.revive || p.revives >= revives()) return;
      const ok = await watched((msg as { token?: unknown } | null)?.token, "revive", seat.account);
      if (ok) p.revive = true;
      client.send("revive", { ok });
    },
    video: async (client: Client, msg: unknown) => {
      const m = msg as { id?: unknown; token?: unknown } | null;
      const seat = this.seats.get(client.sessionId);
      const item = videoItems().find((v) => v.id === m?.id);
      if (!seat || !item) return;
      const ok = await watched(m.token, `item-${item.id}`, seat.account);
      const out = ok ? await seat.watched(item.id, item.videos) : { ok: false, why: "video" };
      if (this.seats.get(client.sessionId) === seat) client.send("shop", { ...out, do: "video", id: item.id });
    },
    double: async (client: Client, msg: unknown) => {
      const seat = this.seats.get(client.sessionId);
      const amount = this.doubles.get(client.sessionId) ?? 0;
      if (!seat || !amount) return;
      this.doubles.delete(client.sessionId); // once per round, whatever happens
      const ok = await watched((msg as { token?: unknown } | null)?.token, "double-round-cash", seat.account);
      if (!ok) {
        this.doubles.set(client.sessionId, amount);
        client.send("shop", { ok: false, why: "video", do: "double" });
        return;
      }
      seat.earn(amount);
      client.send("cash", { amount, kind: "double", repeat: 0 });
    },
    auth: (client: Client, msg: unknown) => {
      this.seats.get(client.sessionId)?.signIn((msg as { token?: unknown } | null)?.token);
    },
  };

  onCreate() {
    this.sim.rounds = ROUND.on;
    this.sim.endless = !ROUND.on;
    this.useKnobs();
    this.offKnobs = onKnobsChange(() => this.useKnobs());
    // Fixed steps from a measured clock; a long stall is dropped, not replayed.
    this.setSimulationInterval((ms) => {
      this.owed = Math.min(this.owed + ms, 250);
      while (this.owed >= STEP * 1000) {
        this.owed -= STEP * 1000;
        this.sim.step();
      }
      this.flushEvents();
    }, 1000 / 60);
    this.clock.setInterval(() => {
      for (const [id, seat] of this.seats) {
        this.countPoints(id);
        seat.tick();
      }
    }, SEAT_TICK_MS);
  }

  // Everybody plays at once, as nobody: ids in here are the server's session ids, and any userId a
  // client sends is ignored. The account comes after the `auth` message, when Bloxity confirms it.
  onJoin(client: Client, options?: { name?: unknown; touch?: unknown }) {
    const own = cleanName(options?.name);
    this.sim.addPilot(client.sessionId, own, { touch: options?.touch === true, manual: true });
    this.seats.set(client.sessionId, new Seat(
      (who) => this.sim.identify(client.sessionId, who?.id ?? "", who?.name ? cleanName(who.name) : own),
      () => this.outfit(client),
      (text, gain) => client.send("mission", { text, ...gain }),
    ));
    this.outfit(client);
    // The state itself only changes right before a patch (onBeforePatch): a newcomer would otherwise be
    // sent changes to a bot that left before they knew it.
  }

  // The rules of an event apply from the next life on, its look at once.
  private offKnobs = () => {};
  private useKnobs() {
    const { moveSpeed, missileReload, bossChance } = knobValues();
    Object.assign(this.sim.knobs, { moveSpeed, missileReload, bossChance });
    this.broadcast("knobs", knobValues());
  }
  onDispose() {
    this.offKnobs();
  }

  // What this player owns and wears, to their jet and to their hangar.
  private outfit(client: Client) {
    const view = this.seats.get(client.sessionId)?.view();
    if (!view) return; // still loading
    if (!this.looks.has(client.sessionId) && this.seats.get(client.sessionId).xp === 0) this.sim.welcome(client.sessionId);
    this.sim.equip(client.sessionId, view.jet, view.up);
    this.looks.set(client.sessionId, view.look);
    client.send("knobs", knobValues());
    client.send("profile", { ...view, items: videoItems(), revives: revives() });
    const { account, save } = this.seats.get(client.sessionId);
    if (account && save) {
      report(account, save);
      void ribbonsOf(account, save);
      checkRibbons(account, save);
    }
  }

  // Points since the last look go to the mastery of the jet they were made with.
  private countPoints(id: string) {
    const p = this.sim.pilots.get(id);
    if (!p) return;
    const more = Math.round(p.score - (this.counted.get(id) ?? 0));
    this.counted.set(id, p.score);
    if (more > 0) this.seats.get(id)?.count(`mastery.${p.jet}`, more);
  }

  // What the missions count.
  private count(e: SimEvent) {
    const to = (id: string, stat: string, n = 1) => this.seats.get(id)?.count(stat, n);
    const d = e.data as any;
    const who = (id: string) => this.seats.get(id)?.account ?? "";
    if (e.type === "earned") {
      const p = this.sim.pilots.get(e.to);
      d.cash = Math.round(d.cash * (this.seats.get(e.to)?.multiplier ?? 1) * (knobValues().coinsMultiplier as number));
      this.doubles.set(e.to, d.cash);
      if (this.sim.boss) score("boss-damage", who(e.to), Math.round(p?.bossDamage ?? 0));
      if (!this.sim.boss && d.place === 1 && d.score > 0 && p?.untouched && !d.idle && p.flown > UNTOUCHED) award(who(e.to), "untouchable");
    } else if (e.type === "share") score("boss-damage", who(e.to), Math.round(d.damage));
    else if (e.type === "minute") to(e.to, "minutes");
    else if (e.type === "cash" && d.kind === "boss") this.seats.get(e.to)?.count("bosses");
    else if (e.type === "cash" && d.kind === "final") award(who(e.to), "boss-breaker");
    else if (e.type === "bonus" && d.kind === "stunt") {
      const flown = this.routes.get(e.to) ?? new Set();
      this.routes.set(e.to, flown.add(d.name));
      if (flown.size >= this.sim.map.routes.length) award(who(e.to), "stunt-pilot");
    } else if (e.type === "down" && d.by && !d.byWing) {
      const v = this.sim.pilots.get(d.id);
      const by = this.sim.pilots.get(d.by);
      if (v && by && !by.bot && !v.leader && !(v.account && v.account === by.account)) {
        award(by.account, "first-blood");
        if (!v.bot) score("takedowns", by.account, 1);
        score("streak", by.account, by.streak);
        this.seats.get(d.by)?.streak(by.streak);
      }
    }
    if (e.type === "cash") {
      if (d.kind === "assist") to(e.to, "assists");
      else if (d.kind === "win") to(e.to, "wins");
      else if (["balloon", "tank", "cargo"].includes(d.kind)) to(e.to, "targets");
    } else if (e.type === "smash") {
      to(e.to, "smash");
      if (d.n === 5) to(e.to, "combo5");
      if (d.big) to(e.to, "giants");
    } else if (e.type === "bonus") to(e.to, d.kind === "stunt" ? "stunts" : "close");
    else if (e.type === "earned") {
      if (!d.idle) to(e.to, "rounds");
      if (!d.idle && d.place <= 3 && d.score > 0) to(e.to, "podium");
    } else if (e.type === "down" && d.by && !d.byWing) {
      const v = this.sim.pilots.get(d.id);
      if (!v || v.leader) return;
      if (v.account && v.account === this.sim.pilots.get(d.by)?.account) return; // oneself in another tab
      to(d.by, "downs");
      if (!v.bot) to(d.by, "people");
      if (d.weapon === "missile") to(d.by, "missiles");
      if (d.weapon === "guns") to(d.by, "guns");
      if (d.bounty) to(d.by, "bounties");
      if (d.streak === 5) to(d.by, "streak5");
      if (d.streak === 3) to(d.by, "streak3");
      if (d.payback) to(d.by, "payback");
      if (this.sim.worth > 1) to(d.by, "rush");
    }
  }

  // An unexpected disconnect keeps the seat; the autopilot flies meanwhile.
  onDrop(client: Client) {
    this.allowReconnection(client, RECONNECT_SECONDS).catch(() => {});
  }

  onLeave(client: Client) {
    this.flushEvents(); // Cash of the last step
    if (this.sim.pilots.get(client.sessionId)?.alive) this.endLife(client.sessionId);
    this.countPoints(client.sessionId);
    this.counted.delete(client.sessionId);
    this.sim.removePilot(client.sessionId);
    const seat = this.seats.get(client.sessionId);
    if (seat?.account && seat.save) {
      report(seat.account, seat.save);
      checkRibbons(seat.account, seat.save);
      forget(seat.account);
    }
    seat?.leave(); // saves in the background
    this.seats.delete(client.sessionId);
    this.resets.delete(client.sessionId);
    this.looks.delete(client.sessionId);
    this.doubles.delete(client.sessionId);
    this.routes.delete(client.sessionId);
  }

  onBeforePatch() {
    this.sync();
    for (const c of this.clients) this.sendMe(c);
  }

  // The points of one life: the "Best Flight" board.
  private endLife(id: string) {
    const p = this.sim.pilots.get(id);
    const seat = this.seats.get(id);
    if (p && seat) score("best-flight", seat.account, Math.round(p.score - p.lifeScore));
  }

  private flushEvents() {
    const events = this.sim.events;
    if (!events.length) return;
    for (const e of events) {
      const paid = e.type === "cash" && this.seats.get(e.to);
      if (paid) {
        e.data.amount = Math.round((e.data.amount as number) * paid.multiplier * (knobValues().coinsMultiplier as number));
        paid.earn(e.data.amount as number);
        paid.count(`log.m${monthOf(Date.now())}`, e.data.amount as number);
      }
      this.count(e);
      if (e.type === "down") this.endLife(e.data.id as string);
      if (e.type === "minute" || e.type === "share") continue; // only for counting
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
    state.round = sim.round;
    state.map = mapOfRound(sim.rounds ? sim.round : 1);
    state.over = sim.over;
    state.boss = sim.boss ? String.fromCharCode(...sim.boss.hp.map((h, i) => Math.ceil((h / sim.boss.max[i]) * 100))) : "";
    state.left = Math.max(0, Math.ceil(sim.endless ? sim.bossLeft : sim.left));
    for (const k of [...state.broken.keys()]) if (!sim.gone[Number(k)]) state.broken.delete(k);
    sim.gone.forEach((stage, i) => { if (stage && state.broken.get(String(i)) !== stage) state.broken.set(String(i), stage); });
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
        state.pilots.set(p.id, o);
      }
      if (o.name !== p.name) o.name = p.name;
      o.user = p.account;
      o.jet = Math.max(0, JETS.findIndex((j) => j.id === p.jet));
      o.maxHp = p.maxHp;
      const seat = this.seats.get(p.leader || p.id);
      if (seat) {
        o.level = levelOf(seat.xp);
        o.prestige = seat.save?.prestige ?? 0;
        const look = this.looks.get(p.leader || p.id);
        for (const k of LOOK_KINDS) (o as any)[k] = lookIndex(look?.[k]);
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
      o.wounds = packWounds(p.zones, p.maxHp - Math.max(0, p.hp), p.maxHp, p.zone);
      o.score = Math.round(p.score);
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
    const seat = this.seats.get(client.sessionId);
    if (!p || !seat) return;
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
      cash: seat.cash,
      xp: seat.xp,
      save: seat.status,
      // Seconds until each duplicate is back, 0 = here.
      wings: [...this.sim.pilots.values()].filter((o) => o.leader === p.id).map((o) => (o.alive ? 0 : o.respawnIn)),
    });
  }
}
