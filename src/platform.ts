import { GAME_SLUG } from "./constants.js";
import type { Save } from "./profile.js";
import { levelOf } from "./shared/jets.js";

// Everything this server tells Bloxity: leaderboards, profile stats, ribbons and videos. All of it from
// numbers the server owns. Without the hosting's token (local play) nothing is sent, and a failed call
// never disturbs the game. The token is never logged.

const TIMEOUT_MS = 8000;
const api = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/+$/, "");
const slug = () => process.env.BLOXITY_GAME_SLUG || GAME_SLUG;
const hosted = () => !!process.env.BLOXITY_REPORT_TOKEN && !!process.env.BLOXITY_GAME_ID;
const user = (id: string) => `legion_${id.replace(/^legion_/, "")}`;
const refused = new Set<string>(); // kinds of call Bloxity does not allow here (dev channel)

// Null = not sent or not answered.
async function call(kind: string, path: string, body: object, open = false): Promise<any | null> {
  if ((!open && !hosted()) || refused.has(kind)) return null;
  try {
    const res = await fetch(`${api()}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(open ? {} : { Authorization: `Bearer ${process.env.BLOXITY_REPORT_TOKEN}` }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!open && (res.status === 401 || res.status === 403)) {
      refused.add(kind);
      console.warn(`[platform] ${kind}: refused (${res.status}), not asking again`);
      return null;
    }
    if (!res.ok) {
      console.warn(`[platform] ${kind}: ${res.status}`);
      return null;
    }
    return await res.json().catch(() => ({}));
  } catch (err) {
    console.warn(`[platform] ${kind}: ${(err as Error)?.name}`);
    return null;
  }
}
const chunks = <T>(list: T[], n: number) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

// --- Leaderboards. The same list is in the client's bloxity.js. The first declaration is for good. ---
export const BOARDS = [
  { id: "round-score", label: "Best Round", order: "desc", mode: "best", format: "number", reset: "weekly" },
  { id: "takedowns", label: "Takedowns", order: "desc", mode: "sum", format: "number", reset: "weekly" },
  { id: "streak", label: "Best Streak", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "boss-damage", label: "Boss Damage", order: "desc", mode: "sum", format: "number", reset: "weekly" },
];
let scores = new Map<string, { board: string; userId: string; score: number }>();
export function score(board: string, id: string, n: number) {
  if (!hosted() || !id || !Number.isSafeInteger(n) || n <= 0) return;
  const key = `${board}/${id}`;
  const was = scores.get(key)?.score ?? 0;
  const sum = BOARDS.find((b) => b.id === board)?.mode === "sum";
  scores.set(key, { board, userId: user(id), score: sum ? was + n : Math.max(was, n) });
}
async function sendScores() {
  const all = [...scores.values()];
  scores = new Map();
  for (const list of chunks(all, 200)) {
    const res = await call("leaderboards", `/v1/leaderboards/hosted/${process.env.BLOXITY_GAME_ID}/report`, { boards: BOARDS, scores: list });
    if (res?.dropped && JSON.stringify(res.dropped) !== "{}" && res.dropped !== 0) console.warn("[platform] leaderboards dropped:", JSON.stringify(res.dropped));
    // Not answered: once more next time, unless something newer is waiting. A sum may not be sent twice.
    if (!res && !refused.has("leaderboards")) for (const s of list) if (BOARDS.find((b) => b.id === s.board)?.mode === "best") score(s.board, s.userId.slice(7), s.score);
  }
}

// --- Profile stats ----------------------------------------------------------------------------------
const STATS = [
  { key: "pilot_level", label: "Pilot Level", type: "number", sortOrder: 1 },
  { key: "wins", label: "Rounds Won", type: "number", sortOrder: 2 },
  { key: "takedowns", label: "Takedowns", type: "number", sortOrder: 3 },
  { key: "best_streak", label: "Best Streak", type: "number", sortOrder: 4 },
  { key: "jets_owned", label: "Jets Owned", type: "number", sortOrder: 5 },
  { key: "bosses_beaten", label: "Bosses Beaten", type: "number", sortOrder: 6 },
];
const stats = new Map<string, Record<string, number>>();
export function report(id: string, s: Save) {
  if (!hosted()) return;
  stats.set(user(id), { pilot_level: levelOf(s.xp), wins: s.wins ?? 0, takedowns: s.downs ?? 0, best_streak: s.streak ?? 0, jets_owned: s.jets.length, bosses_beaten: s.bosses ?? 0 });
}
async function sendStats() {
  const rows = [...stats].map(([userId, values]) => ({ userId, stats: values }));
  stats.clear();
  for (const players of chunks(rows, 200)) await call("stats", `/v1/games/${process.env.BLOXITY_GAME_ID}/stats`, { definitions: STATS, players });
}

// --- Ribbons. Keys are for good. ---------------------------------------------------------------------
const ribbon = (key: string, name: string, description: string, rarity: string, reached: ((s: Save) => boolean) | null) => ({ key, name, description, rarity, icon: `/ribbons/${key}.png`, reached });
// reached: decided from the save, so that old players get theirs too. null: awarded at the moment itself.
export const RIBBONS = [
  ribbon("first-flight", "First Flight", "Join the game", "common", () => true),
  ribbon("first-blood", "First Takedown", "Take down a jet", "common", null),
  ribbon("top-gun", "Top Gun", "Win a round", "uncommon", (s) => (s.wins ?? 0) > 0),
  ribbon("stunt-pilot", "Stunt Pilot", "Fly every stunt route in one visit", "uncommon", null),
  ribbon("payback", "Payback", "Get 25 paybacks", "uncommon", (s) => (s.paybacks ?? 0) >= 25),
  ribbon("streak-8", "Sky Legend", "Reach a streak of 8", "rare", (s) => (s.streak ?? 0) >= 8),
  ribbon("collector", "Collector", "Own 5 jets", "rare", (s) => s.jets.length >= 5),
  ribbon("boss-breaker", "Boss Breaker", "Land the last hit on the airship", "epic", null),
  ribbon("prestige-1", "Prestige", "Prestige once", "epic", (s) => (s.prestige ?? 0) > 0),
  ribbon("untouchable", "Untouchable", "Win a full round without going down", "legendary", null),
];
const owned = new Map<string, Set<string>>(); // account -> what Bloxity says they have
let awards: { userId: string; key: string }[] = [];
export async function ribbonsOf(id: string, s: Save) {
  if (!hosted() || owned.has(id)) return;
  const res = await call("ribbons", `/v1/game-badges/hosted/${process.env.BLOXITY_GAME_ID}/owned`, { gameSlug: slug(), userIds: [user(id)] });
  if (!res) return;
  const has = res.owned?.[id] ?? res.owned?.[user(id)];
  owned.set(id, new Set(Array.isArray(has) ? has : []));
  checkRibbons(id, s);
}
export function checkRibbons(id: string, s: Save) {
  for (const r of RIBBONS) if (r.reached?.(s)) award(id, r.key);
}
export function award(id: string, key: string) {
  const has = owned.get(id);
  if (!has || has.has(key)) return;
  has.add(key);
  awards.push({ userId: user(id), key });
}
export function forget(id: string) {
  owned.delete(id);
}
async function sendAwards() {
  const all = awards;
  awards = [];
  for (const list of chunks(all, 200)) {
    const res = await call("ribbons", `/v1/game-badges/hosted/${process.env.BLOXITY_GAME_ID}/award`, { gameSlug: slug(), awards: list });
    if (!res && !refused.has("ribbons")) awards.push(...list); // harmless to send twice
  }
}

// --- Videos ----------------------------------------------------------------------------------------------
export const VIDEO_ITEMS = [
  { id: "cash-boost", name: "2x Cash", description: "Double Cash for 10 minutes", videos: 1, kind: "timed", best: false },
  { id: "supply-crate", name: "Supply Crate", description: "One crate", videos: 2, kind: "repeatable", best: false },
  { id: "comet-trail", name: "Comet Trail", description: "A blazing contrail", videos: 4, kind: "permanent", best: false },
  { id: "aurora-paint", name: "Aurora Paint", description: "Northern lights for your jet", videos: 10, kind: "permanent", best: true },
];
let videoConfig: any = null; // Bloxity's admins decide prices, order and what is on
export function videoItems(): { id: string; name: string; description: string; videos: number; best: boolean }[] {
  const list = Array.isArray(videoConfig?.items) ? videoConfig.items : VIDEO_ITEMS;
  return list.flatMap((c: any) => {
    const ours = VIDEO_ITEMS.find((v) => v.id === c?.id);
    if (!ours || c.enabled === false) return [];
    return [{ id: ours.id, name: ours.name, description: ours.description, videos: Number.isInteger(c.videos) && c.videos > 0 ? c.videos : ours.videos, best: !!c.best }];
  });
}
export const revives = () => (videoConfig?.revive?.enabled === false ? 0 : Number.isInteger(videoConfig?.revive?.perRun) ? videoConfig.revive.perRun : 1);
async function readVideoConfig() {
  if (!hosted()) return;
  try {
    const res = await fetch(`${api()}/v1/video-rewards/${slug()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = res.ok ? await res.json() : null;
    if (body?.config) videoConfig = body.config; // else: the last good answer
  } catch {
    // The last good answer.
  }
}
// A watched video: true only when Bloxity confirms this very token, for this use and this player.
export async function watched(token: unknown, placement: string, account: string): Promise<boolean> {
  if (typeof token !== "string" || !token || token.length > 3000) return false;
  const res = await call("reward", "/v1/ads/reward/verify", { gameSlug: slug(), rewardToken: token }, true);
  if (res?.valid !== true || res.placement !== placement) return false;
  return !account || !res.userId || user(String(res.userId)) === user(account);
}

// --- The clock ------------------------------------------------------------------------------------------------
export async function flushPlatform() {
  await Promise.all([sendScores(), sendStats(), sendAwards()]);
}
export function startPlatform() {
  if (!hosted()) return;
  const every = (ms: number, job: () => unknown) => setInterval(job, ms).unref();
  every(15_000, sendScores);
  every(15_000, sendAwards);
  every(60_000, sendStats);
  every(60_000, readVideoConfig);
  void readVideoConfig();
  const declare = async (kind: string, path: string, body: object) => {
    while (!(await call(kind, path, body))) {
      if (refused.has(kind)) return;
      await new Promise((r) => setTimeout(r, 30_000).unref());
    }
  };
  void declare("ribbons", `/v1/game-badges/hosted/${process.env.BLOXITY_GAME_ID}/declare`, { gameSlug: slug(), badges: RIBBONS.map(({ reached, ...r }) => r) });
  void declare("videos", `/v1/video-rewards/hosted/${process.env.BLOXITY_GAME_ID}/declare`, { gameSlug: slug(), revive: true, items: VIDEO_ITEMS });
}
export function __resetPlatformForTest() {
  refused.clear();
  owned.clear();
  stats.clear();
  scores.clear();
  awards = [];
  videoConfig = null;
}
