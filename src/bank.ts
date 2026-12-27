import { verifyToken, type Identity } from "./identity.js";
import { dailyView } from "./daily.js";
import { applyTo, buy, daily, due, missions, once, openCrate, prestige, readCounts, step, readSave, swap, takeDaily, videoStep, wear, type Answer, type Change, type Counts, type Save } from "./profile.js";
import { addCash, change, loadSave, newPaymentId, takeFromGuest } from "./saves.js";
import { DAILY_CASH } from "./shared/goals.js";
import { monthOf, PRESTIGE } from "./shared/log.js";

// Between the fight and the database: whose Cash it is, and when it is saved. The game never waits for
// any of this.

const SAVE_MS = 60_000;
const TOKEN_MAX = 3500; // characters
const CHECK_GAP_MS = 1000; // between two token checks of one player
const CLOSE_TRIES = 60;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Saves of players who left. The server waits for them before it stops.
const leaving = new Set<Promise<void>>();
function inBackground(work: Promise<void>) {
  const p = work.catch((err) => console.error("[bank]", err)).finally(() => leaving.delete(p));
  leaving.add(p);
  return p;
}
export async function finishSaves(ms = 8000) {
  const end = Date.now() + ms;
  while (leaving.size && Date.now() < end) await Promise.race([Promise.all(leaving), wait(end - Date.now())]);
}

export type Outcome = { ok: true; result?: Record<string, unknown> } | { ok: false; why: string };
type Tally = Record<string, number>;
// Tally entries that are fields of the save, not missions.
const isField = (stat: string) => stat.includes(".");
const missionsOnly = (t: Tally) => Object.fromEntries(Object.entries(t).filter(([k]) => !isField(k)));
const fieldsOf = (t: Tally) => Object.fromEntries(Object.entries(t).filter(([k]) => isField(k)));
const plus = (a: Tally, b: Tally, k = 1) => {
  const out = { ...a };
  for (const [stat, n] of Object.entries(b)) if (!(out[stat] = (out[stat] ?? 0) + n * k)) delete out[stat];
  return out;
};

// What one person owns, during one visit. Without an account it lives in memory only.
class Wallet {
  private data: Save | null; // what the database last said
  private earned = 0; // this visit
  private settled = 0; // of that, safely in the database
  private tally: Tally = {}; // things done that are not saved yet, for the missions
  private payment: { id: string; amount: number; tally: Tally; counts: Counts } | null = null; // being added; kept until we know it arrived
  private work: Promise<boolean> | null = null;
  private line: Promise<unknown> = Promise.resolve(); // one database job after the other
  private savedAt = Date.now();
  streak = 0; // the best of this visit
  private paying = false;
  failing = false;
  closed: Promise<void> | null = null;

  // before: the wallet of the guest who signed in to this account.
  constructor(readonly who: Identity | null, private changed: () => void, private rewarded: (text: string, gain: object) => void, private before: Wallet | null = null) {
    this.data = who ? null : readSave(null);
  }

  get total() {
    return (this.data?.cash ?? 0) + this.unsaved;
  }
  get xp() {
    return (this.data?.xp ?? 0) + this.unsaved;
  }
  get loaded() {
    return this.data !== null;
  }
  get unsaved() {
    return this.earned - this.settled;
  }
  // Something still has to reach the database: Cash, or what the guest before us earned.
  private get open() {
    return this.unsaved > 0 || !!this.before;
  }
  private get counts(): Counts {
    const c = readCounts(this.data ?? {});
    return { ...c, today: plus(c.today, missionsOnly(this.tally)), thisWeek: plus(c.thisWeek, missionsOnly(this.tally)) };
  }

  earn(amount: number) {
    if (this.who) this.earned += amount;
    else this.data = { ...this.data, cash: this.data.cash + amount, xp: this.data.xp + amount };
  }
  count(stat: string, n = 1) {
    this.tally = plus(this.tally, { [stat]: n });
    if (this.data && !this.paying && this.owing.length) this.payMissions();
  }
  // Rewards due, with what is not saved yet.
  private get owing() {
    const s = this.data;
    const live = (field: "mastery" | "log") => {
      const out = { ...s[field] };
      for (const [k, n] of Object.entries(this.tally)) if (k.startsWith(`${field}.`)) out[k.slice(field.length + 1)] = (out[k.slice(field.length + 1)] ?? 0) + n;
      return out;
    };
    return due({ ...s, mastery: live("mastery"), log: live("log") }, this.counts);
  }
  private async payMissions() {
    this.paying = true;
    for (let i = 0; i < 30; i++) {
      const next = this.data && this.owing[0];
      if (!next) break;
      const done = await this.act((s) => (next.key.startsWith("paid.") ? step(s, next.key, next.gain) : once(s, next.key, next.gain)));
      if (done.ok) this.rewarded(next.text, done.result ?? next.gain);
      else if ("why" in done && done.why === "offline") break;
    }
    this.paying = false;
  }

  // The save with what is not in the database yet.
  get now(): Save | null {
    const s = this.data;
    if (!s) return null;
    const t = this.tally;
    return { ...s, cash: this.total, xp: this.xp, wins: (s.wins ?? 0) + (t.wins ?? 0), downs: (s.downs ?? 0) + (t.people ?? 0), bosses: (s.bosses ?? 0) + (t.bosses ?? 0), paybacks: (s.paybacks ?? 0) + (t.payback ?? 0), streak: Math.max(s.streak ?? 0, this.streak) };
  }

  // What the hangar shows.
  view() {
    const s = this.data;
    if (!s) return null;
    const d = daily(s);
    const { jets, jet, up, looks, look, crates, videos, boostUntil, mastery, log, paid, prestige: rank } = s;
    return { jets, jet, up, looks, look, crates, videos: videos ?? {}, mastery: mastery ?? {}, log: log?.[`m${monthOf(Date.now())}`] ?? 0, month: monthOf(Date.now()), paid: paid ?? {}, prestige: rank ?? 0, boost: Math.max(0, (boostUntil ?? 0) - Date.now()), missions: missions(s, this.counts), daily: dailyView(d), guest: !this.who };
  }

  private next<T>(job: () => Promise<T>): Promise<T> {
    const p = this.line.then(job);
    this.line = p.catch(() => {});
    return p;
  }

  // Loads if needed, then adds what is not saved yet. False when the database did not answer.
  save(): Promise<boolean> {
    return (this.work ??= this.next(() => this.run()).finally(() => (this.work = null)));
  }
  private async run() {
    const { who } = this;
    if (!who) {
      // In memory: what an account would get with its next save.
      const inc = fieldsOf(this.tally);
      if (Object.keys(inc).length) {
        this.data = applyTo(this.data, { when: {}, update: { $inc: inc } });
        this.tally = missionsOnly(this.tally);
      }
      return true;
    }
    try {
      const fresh = !this.data;
      if (fresh) await this.load(who);
      if (!this.payment && (this.unsaved > 0 || Object.keys(this.tally).length)) {
        this.payment = { id: newPaymentId(), amount: this.unsaved, tally: this.tally, counts: this.counts };
      }
      if (this.payment) {
        const { id, amount, tally, counts } = this.payment;
        const more: Tally = fieldsOf(tally);
        if (tally.wins) more.wins = tally.wins;
        if (tally.people) more.downs = tally.people;
        if (tally.bosses) more.bosses = tally.bosses;
        if (tally.payback) more.paybacks = tally.payback;
        this.data = await addCash(who.id, who.name, amount, id, more, counts, this.streak > (this.data.streak ?? 0) ? { streak: this.streak } : {});
        this.settled += amount;
        this.tally = plus(this.tally, tally, -1);
        this.payment = null;
      }
      this.savedAt = Date.now();
      this.failing = false;
      if (fresh) this.changed();
      return true;
    } catch (err) {
      if (!this.failing) console.warn("[bank] could not save, trying again:", (err as Error)?.message);
      this.failing = true;
      return false;
    }
  }
  private async load(who: Identity) {
    // Money of an earlier visit, or of the guest this was, may still be on its way in.
    const { before } = this;
    if (before) await Promise.race([before.closed, wait(5000)]);
    if (before?.unsaved) throw new Error("the guest's last save is still open");
    if (lastVisit.has(who.id)) await Promise.race([lastVisit.get(who.id), wait(2000)]);
    const data = await loadSave(who.id, who.name, who.carriedFrom);
    // An account that has a save of its own keeps it; what the guest earned in this visit comes along
    // (unless the guest's whole save just did: then there is nothing left to take).
    if (before?.who && before.settled > 0 && (await takeFromGuest(before.who.id, before.settled))) this.earn(before.settled);
    this.before = null;
    this.data = data;
  }

  // One change to the save: a purchase, a reward. `make` sees the save as it is and answers what to do.
  act(make: (s: Save) => Answer): Promise<Outcome> {
    return this.next(async (): Promise<Outcome> => {
      const { who } = this;
      for (let tries = 0; tries < 3; tries++) {
        if (!(await this.run())) return { ok: false, why: "offline" };
        const what = make(this.data);
        if ("why" in what) return { ok: false, why: what.why };
        if (!who) this.data = applyTo(this.data, what);
        else {
          try {
            // A player's first change may come before their first save.
            const now = (await change(who.id, what)) ?? (this.data.saved ? null : await this.found(who, what));
            this.data = now ?? (await loadSave(who.id, who.name));
            if (!now) continue; // somebody else (another tab) was faster: look again
          } catch (err) {
            console.warn("[bank] a change got no answer:", (err as Error)?.message);
            this.data = null; // it may have happened: read it again
            this.failing = true;
            return { ok: false, why: "offline" };
          }
        }
        this.changed();
        return { ok: true, result: what.result };
      }
      return { ok: false, why: "busy" };
    });
  }
  private async found(who: Identity, what: Change) {
    this.data = await addCash(who.id, who.name, 0, newPaymentId());
    return change(who.id, what);
  }

  // Called every few seconds: tries again after a failure, saves once a minute.
  tick() {
    const waiting = this.unsaved > 0 || Object.keys(this.tally).length > 0;
    if (this.who && (this.failing || !this.data || (waiting && Date.now() - this.savedAt >= SAVE_MS))) this.save();
  }

  // The visit is over: save the rest, however long the database takes (10 minutes at most).
  close() {
    const { who } = this;
    if (!who || this.closed) return;
    this.closed = inBackground(
      (async () => {
        await this.line; // a purchase under way
        if (!this.open && Object.keys(this.tally).length) await this.save(); // missions: one try
        for (let i = 0; i < CLOSE_TRIES; i++) {
          // A save already under way may have started before the last takedown: hence the second look.
          if (!this.open || ((await this.save()) && !this.open)) return;
          if (this.failing) await wait(Math.min(500 * 2 ** i, 10_000));
        }
        console.error(`[bank] gave up saving ${this.unsaved} Cash`);
      })(),
    );
    const { closed } = this;
    lastVisit.set(who.id, closed);
    closed.finally(() => lastVisit.get(who.id) === closed && lastVisit.delete(who.id));
  }
}
const lastVisit = new Map<string, Promise<void>>(); // account -> its wallet that is being closed

// What the HUD says about it. "" = nobody has told us yet whether this player has an account.
export type SaveStatus = "" | "guest" | "ok" | "off";

// One player in a room. changed: what they own is different now. rewarded: a mission paid. signedIn runs when Bloxity has confirmed who they are, and with null when they
// are (again) nobody.
export class Seat {
  private wallet: Wallet;
  private token: string | null | undefined = undefined; // the newest one, undefined = never told
  private checked: string | null | undefined = undefined; // the one the wallet belongs to
  private checking: Promise<void> | null = null;
  private down = false;
  private left = false;

  constructor(private signedIn: (who: Identity | null) => void, private changed = () => {}, private rewarded: (text: string, gain: object) => void = () => {}) {
    this.wallet = this.open(null);
  }
  private open(who: Identity | null, before: Wallet | null = null): Wallet {
    const w: Wallet = new Wallet(who, () => w === this.wallet && this.changed(), (t, g) => w === this.wallet && this.rewarded(t, g), before);
    return w;
  }

  get cash() {
    return this.wallet.total;
  }
  get status(): SaveStatus {
    if (this.token === undefined) return "";
    if (this.down || this.wallet.failing) return "off";
    if (this.checking || (this.wallet.who && !this.wallet.loaded)) return "";
    return this.wallet.who ? "ok" : "guest";
  }
  get xp() {
    return this.wallet.xp;
  }
  view() {
    return this.wallet.view();
  }
  earn(amount: number) {
    this.wallet.earn(amount);
  }
  count(stat: string, n = 1) {
    this.wallet.count(stat, n);
  }
  streak(n: number) {
    this.wallet.streak = Math.max(this.wallet.streak, n);
  }
  get account() {
    return this.wallet.who?.id ?? "";
  }
  get save() {
    return this.wallet.now;
  }
  // Double Cash from a video.
  get multiplier() {
    const s = this.wallet.now;
    return ((s?.boostUntil ?? 0) > Date.now() ? 2 : 1) * (1 + (s?.prestige ?? 0) * PRESTIGE.cash);
  }
  // A confirmed video towards an item.
  watched(id: string, needed: number) {
    return this.wallet.act((s) => videoStep(s, id, needed));
  }

  // The client's `shop` message. One at a time.
  private busy = false;
  async ask(raw: unknown): Promise<Outcome> {
    const m = (raw && typeof raw === "object" ? raw : {}) as { do?: unknown; kind?: unknown; id?: unknown };
    if (this.busy) return { ok: false, why: "busy" };
    this.busy = true;
    try {
      return await this.wallet.act((s) => {
        if (m.do === "buy") return buy(s, m.kind, m.id);
        if (m.do === "wear") return wear(s, m.kind, m.id);
        if (m.do === "crate") return openCrate(s);
        if (m.do === "daily") return takeDaily(s, m.id, DAILY_CASH);
        if (m.do === "swap") return swap(s, m.id);
        if (m.do === "prestige") return prestige(s);
        return { why: "unknown" };
      });
    } finally {
      this.busy = false;
    }
  }

  // The client's `auth` message: a token, or null for nobody.
  signIn(raw: unknown) {
    if (this.left) return;
    this.token = typeof raw === "string" && raw && raw.length <= TOKEN_MAX ? raw : null;
    this.check();
  }

  tick() {
    this.check();
    this.wallet.tick();
  }

  leave() {
    if (this.left) return;
    this.left = true;
    inBackground(
      (async () => {
        // Money earned before Bloxity answered still belongs to somebody.
        for (let i = 0; i < 5 && this.checked !== this.token; i++) {
          if (i) await wait(1000);
          await this.check();
        }
        this.wallet.close();
        await this.wallet.closed;
      })(),
    );
  }

  // One check at a time, always of the newest token.
  private check() {
    if (this.checked === this.token) return this.checking;
    return (this.checking ??= this.runCheck().finally(() => {
      this.checking = null;
      if (!this.down) this.check(); // a token that came in just as this one was done
    }));
  }
  private async runCheck() {
    while (this.checked !== this.token) {
      const { token } = this;
      if (token) {
        const verdict = await verifyToken(token);
        this.down = verdict.status === "down";
        if (this.down) return; // tick() asks again
        if (this.token === token) this.become(verdict.status === "ok" ? verdict.who : null);
      } else {
        this.down = false;
        this.become(null);
      }
      this.checked = token;
      if (this.checked !== this.token) await wait(CHECK_GAP_MS);
    }
  }

  private become(who: Identity | null) {
    const old = this.wallet;
    if ((old.who?.id ?? "") !== (who?.id ?? "")) {
      const wasGuest = !!old.who && !!who?.carriedFrom.includes(old.who.id);
      this.wallet = this.open(who, wasGuest ? old : null);
      if (old.who) old.close();
      else this.wallet.earn(old.xp); // all they earned before signing in, also what they spent of it
    }
    this.wallet.save();
    this.signedIn(who);
    this.changed();
  }
}
