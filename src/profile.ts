import { CRATE, LOOK_KINDS, LOOKS, lookOf } from "./shared/looks.js";
import { JETS, levelOf, MAX_LEVEL, UPGRADE_LEVELS, UPGRADES, upgradePrice } from "./shared/jets.js";
import { LOG_TIERS, logGain, logTier, masteryGain, masteryTier, monthOf, onSale, PRESTIGE } from "./shared/log.js";
import { dailyGoals, WEEKLY, weekOf } from "./shared/goals.js";
import { claimDaily, dailyFields, readDaily, rollDaily, utcDay } from "./daily.js";
import type { PlayerDoc } from "./db.js";

// What a player owns, and the rules for changing it. No database in here: every change is worked out as
// a condition and an update, which saves.ts runs in one step, or which runs on a guest's copy in memory.

export interface Save extends Omit<PlayerDoc, "_id" | "version" | "updatedAt"> {
  cash: number;
  xp: number; // all Cash ever earned
  jets: string[];
  jet: string;
  up: Record<string, number>;
  looks: string[];
  look: Record<string, string>; // kind -> id
  crates: number;
  got: string[]; // rewards already paid
  saved: boolean; // it is in the database
}
const num = (x: unknown) => (Number.isSafeInteger(x) ? (x as number) : 0);
const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : []);
// A save with every hole filled and nothing in it this version does not know.
export function readSave(doc: Partial<PlayerDoc> | null): Save {
  const jets = ["sparrow", ...list(doc?.jets).filter((id) => id !== "sparrow" && JETS.some((j) => j.id === id))];
  const looks = list(doc?.looks).filter((id) => lookOf(id));
  return {
    ...doc, cash: num(doc?.cash), xp: num(doc?.xp), jets, looks,
    jet: jets.includes(doc?.jet) ? doc.jet : "sparrow",
    up: Object.fromEntries(UPGRADES.map((u) => [u.id, Math.min(UPGRADE_LEVELS, Math.max(0, num(doc?.up?.[u.id])))])),
    look: Object.fromEntries(LOOK_KINDS.map((k) => [k, looks.includes(doc?.look?.[k]) ? doc.look[k] : ""])),
    crates: num(doc?.crates), got: list(doc?.got), saved: !!(doc as { version?: number })?.version,
  };
}

// One atomic change: it only happens while `when` still holds.
export interface Change { when: Record<string, unknown>; update: Record<string, Record<string, unknown>>; result?: Record<string, unknown> }
export type Answer = Change | { why: string };
const no = (why: string): Answer => ({ why });

export function buy(s: Save, kind: unknown, id: unknown): Answer {
  const level = levelOf(s.xp);
  if (kind === "upgrade") {
    const u = UPGRADES.find((x) => x.id === id);
    if (!u) return no("unknown");
    const now = s.up[u.id];
    if (now >= UPGRADE_LEVELS) return no("max");
    const price = upgradePrice(now);
    if (s.cash < price) return no("cash");
    return { when: { cash: { $gte: price }, [`up.${u.id}`]: now || null }, update: { $inc: { cash: -price }, $set: { [`up.${u.id}`]: now + 1 } } };
  }
  const jet = kind === "jet" && JETS.find((j) => j.id === id);
  const item = jet || (kind === "look" && lookOf(id as string));
  if (!item) return no("unknown");
  const [field, owned] = jet ? ["jets", s.jets] : ["looks", s.looks];
  if (!jet && !onSale(item, monthOf(Date.now()))) return no("unknown");
  if ((owned as string[]).includes(item.id)) return no("owned");
  if (level < item.level) return no("level");
  if (s.cash < item.price) return no("cash");
  const on = jet ? { jet: jet.id } : { [`look.${lookOf(item.id).kind}`]: item.id }; // worn at once
  return { when: { cash: { $gte: item.price }, [field as string]: { $ne: item.id } }, update: { $inc: { cash: -item.price }, $push: { [field as string]: item.id }, $set: on } };
}

// id "" takes a cosmetic off.
export function wear(s: Save, kind: unknown, id: unknown): Answer {
  if (kind === "jet") return s.jets.includes(id as string) ? { when: {}, update: { $set: { jet: id } } } : no("not yours");
  if (!LOOK_KINDS.includes(kind as string) || (id !== "" && (lookOf(id as string)?.kind !== kind || !s.looks.includes(id as string)))) return no("not yours");
  return { when: {}, update: { $set: { [`look.${kind}`]: id } } };
}

export function openCrate(s: Save, random = Math.random): Answer {
  if (s.crates < 1) return no("none");
  let r = random();
  const prize = CRATE.find((c) => (r -= c.chance) < 0) ?? CRATE[0];
  const when: Change["when"] = { crates: s.crates };
  if (!prize.look) return { when, update: { $inc: { crates: -1, cash: prize.cash, xp: prize.cash } }, result: { cash: prize.cash } };
  const pool = LOOKS.filter((l) => !(l as { earned?: string }).earned);
  const found = pool[Math.floor(random() * pool.length)];
  if (s.looks.includes(found.id)) return { when, update: { $inc: { crates: -1, cash: prize.twice, xp: prize.twice } }, result: { cash: prize.twice, look: found.id, twice: true } };
  return { when: { ...when, looks: { $ne: found.id } }, update: { $inc: { crates: -1 }, $push: { looks: found.id } }, result: { look: found.id } };
}

// A reward that is paid once: `key` goes into the save together with it.
export const GOT_KEPT = 160; // a month of the Flight Log and all missions besides
export interface Gain { cash?: number; crates?: number; look?: string }
export function once(s: Save, key: string, gain: Gain): Answer {
  if (s.got.includes(key)) return no("owned");
  if (gain.look && s.looks.includes(gain.look)) gain = { cash: 1000 };
  const inc: Record<string, number> = {};
  if (gain.cash) inc.cash = inc.xp = gain.cash;
  if (gain.crates) inc.crates = gain.crates;
  const push: Record<string, unknown> = { got: { $each: [key], $slice: -GOT_KEPT } };
  if (gain.look) push.looks = gain.look;
  return { when: { got: { $ne: key }, ...(gain.look ? { looks: { $ne: gain.look } } : {}) }, update: { ...(Object.keys(inc).length ? { $inc: inc } : {}), $push: push }, result: gain as Record<string, unknown> };
}

// One more video towards an item; the last one gives it in the same step.
export const BOOST_MS = 10 * 60_000;
const VIDEO_LOOKS: Record<string, string> = { "comet-trail": "t-comet", "aurora-paint": "p-aurora" };
export function videoStep(s: Save, id: string, needed: number, now = Date.now()): Answer {
  const have = num(s.videos?.[id]);
  const field = `videos.${id}`;
  const when: Change["when"] = { [field]: s.videos?.[id] ?? null };
  const look = VIDEO_LOOKS[id];
  if (look && s.looks.includes(look)) return no("owned");
  if (have + 1 < needed) return { when, update: { $set: { [field]: have + 1 } }, result: { id, have: have + 1 } };
  const result = { id, given: true };
  if (look) return { when, update: { $set: { [field]: 0, [`look.${lookOf(look).kind}`]: look }, $push: { looks: look } }, result };
  if (id === "supply-crate") return { when, update: { $set: { [field]: 0 }, $inc: { crates: 1 } }, result };
  return { when, update: { $set: { [field]: 0, boostUntil: Math.max(now, num(s.boostUntil)) + BOOST_MS } }, result };
}

// The next step of a mastery or of the Flight Log: `field` counts the steps paid.
export function step(s: Save, field: string, gain: Gain): Answer {
  const now = num(s.paid?.[field.slice(5)]);
  if (gain.look && s.looks.includes(gain.look)) gain = { cash: 1000 };
  const inc: Record<string, number> = { [field]: 1 };
  if (gain.cash) inc.cash = inc.xp = gain.cash;
  if (gain.crates) inc.crates = gain.crates;
  return { when: { [field]: now || null }, update: { $inc: inc, ...(gain.look ? { $push: { looks: gain.look } } : {}) }, result: gain as Record<string, unknown> };
}

// Level 50 for a badge and more Cash: level and upgrades start again, jets, looks and Cash stay.
export function prestige(s: Save): Answer {
  const now = num(s.prestige);
  if (now >= PRESTIGE.most) return no("max");
  if (levelOf(s.xp) < MAX_LEVEL) return no("level");
  return { when: { prestige: now || null, xp: s.xp }, update: { $set: { prestige: now + 1, xp: 0, up: {} } } };
}

// --- Missions -----------------------------------------------------------------------------------
export interface Counts { day: number; week: number; today: Record<string, number>; thisWeek: Record<string, number>; rolls: number[] }
export function readCounts(s: Partial<PlayerDoc>, day = utcDay()): Counts {
  const c: any = s.counts;
  const week = weekOf(day);
  const clean = (o: any) => Object.fromEntries(Object.entries(o ?? {}).filter(([, n]) => Number.isSafeInteger(n))) as Record<string, number>;
  return {
    day, week,
    today: c?.day === day ? clean(c.today) : {},
    thisWeek: c?.week === week ? clean(c.thisWeek) : {},
    rolls: c?.day === day && Array.isArray(c.rolls) && c.rolls.length === 3 ? c.rolls.map((x: unknown) => (x ? 1 : 0)) : [0, 0, 0],
  };
}
export function missions(s: Save, c: Counts) {
  const row = (g: { text: string; n: number; cash: number; stat: string }, key: string, counts: Record<string, number>) => ({ key, text: g.text, n: g.n, cash: g.cash, have: Math.min(g.n, counts[g.stat] ?? 0), done: s.got.includes(key) });
  return {
    daily: dailyGoals(c.day, c.rolls).map((g, i) => row(g, `d${c.day}.${i}${c.rolls[i] ? "r" : ""}`, c.today)),
    weekly: WEEKLY.map((g, i) => row(g, `w${c.week}.${i}`, c.thisWeek)),
    canRoll: !c.rolls.some(Boolean),
  };
}
// Another mission instead of daily number i, once a day.
export function swap(s: Save, i: unknown): Answer {
  const c = readCounts(s);
  const { daily, canRoll } = missions(s, c);
  if (!canRoll || !daily[i as number]) return no("used");
  if (daily[i as number].done) return no("owned");
  const { today, thisWeek, day, week } = c;
  return { when: {}, update: { $set: { counts: { day, week, today, thisWeek, rolls: c.rolls.map((_, k) => Number(k === i)) } } } };
}
// Rewards that are due and not paid yet.
export function due(s: Save, c: Counts) {
  const { daily, weekly } = missions(s, c);
  const out: { key: string; gain: Gain; text: string }[] = [];
  for (const m of [...daily, ...weekly]) if (m.have >= m.n && !m.done) out.push({ key: m.key, gain: { cash: m.cash }, text: m.text });
  if (daily.every((m) => m.have >= m.n)) {
    const key = `d${c.day}.all`;
    if (!s.got.includes(key)) out.push({ key, gain: { crates: 1 }, text: "All three missions of today" });
  }
  // How far each was paid is a number in the save, so nothing is ever paid again.
  for (const j of JETS) {
    const paid = num(s.paid?.[j.id]);
    if (paid < masteryTier(num(s.mastery?.[j.id]))) out.push({ key: `paid.${j.id}`, gain: masteryGain(j.id, paid + 1), text: `${j.name} mastery ${paid + 1}` });
  }
  const month = monthOf(Date.now());
  const paid = num(s.paid?.[`m${month}`]);
  if (paid < Math.min(LOG_TIERS, logTier(num(s.log?.[`m${month}`])))) out.push({ key: `paid.m${month}`, gain: logGain(month, paid + 1), text: `Flight Log ${paid + 1}` });
  return out;
}

// --- Daily reward ---------------------------------------------------------------------------------
export function daily(s: Save, day = utcDay()) {
  const d = readDaily(s);
  rollDaily(d, day);
  return d;
}
export function takeDaily(s: Save, i: unknown, cashOf: number[], day = utcDay()): Answer {
  const d = daily(s, day);
  if (!claimDaily(d, i)) return no("owned");
  const cash = cashOf[i as number];
  // Compared with what was read: two tabs cannot take the same day twice.
  const when = { dailyLast: s.dailyLast ?? null, dailyClaimed: s.dailyClaimed ?? null };
  return { when, update: { $inc: { cash, xp: cash }, $set: dailyFields(d) as unknown as Record<string, unknown> }, result: { cash } };
}

// --- Memory -----------------------------------------------------------------------------------------
// The same update on a copy in memory, for guests.
export function applyTo(s: Save, { update }: Change): Save {
  const doc: any = structuredClone(s);
  const at = (path: string): [any, string] => {
    const [a, b] = path.split(".");
    return b ? [(doc[a] ??= {}), b] : [doc, a];
  };
  for (const [k, n] of Object.entries(update.$inc ?? {})) { const [o, f] = at(k); o[f] = (o[f] ?? 0) + (n as number); }
  for (const [k, x] of Object.entries(update.$set ?? {})) { const [o, f] = at(k); o[f] = x; }
  for (const [k, x] of Object.entries<any>(update.$push ?? {})) { const [o, f] = at(k); o[f] = x?.$each ? [...(o[f] ?? []), ...x.$each].slice(x.$slice) : [...(o[f] ?? []), x]; }
  return readSave(doc);
}
