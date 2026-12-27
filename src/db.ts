import { MongoClient, type Collection } from "mongodb";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// One player's save, written by the server only (saves.ts).
export interface PlayerDoc {
  _id: string; // Bloxity user id
  username?: string; // display name as of the last save
  cash?: number;
  xp?: number; // all Cash ever earned
  wins?: number; // rounds won
  downs?: number; // people taken down, bots not counted
  jets?: string[]; // owned, besides the free one
  jet?: string; // flown now
  up?: Record<string, number>; // upgrade -> level
  looks?: string[]; // cosmetics owned
  look?: Record<string, string>; // worn, by kind
  crates?: number;
  mastery?: Record<string, number>; // jet -> points made with it
  log?: Record<string, number>; // "m<month>" -> Cash earned by playing in it
  paid?: Record<string, number>; // jet or "m<month>" -> steps of its track already paid
  prestige?: number;
  bosses?: number; // airships brought down
  streak?: number; // the best one
  paybacks?: number;
  videos?: Record<string, number>; // video item -> videos watched towards it
  boostUntil?: number; // ms: double Cash until then
  got?: string[]; // keys of the last rewards paid, so that none is paid twice
  counts?: unknown; // mission progress (profile.ts Counts)
  recent?: string[]; // ids of the last payments added, so that a repeated one is not added twice
  movedTo?: string; // a guest's save that went to this account: used up
  movedFrom?: string; // the guest this save started from
  // Daily Reward (daily.ts).
  dailyDay?: number; // days unlocked this cycle
  dailyLast?: number; // UTC day index of the last unlock
  dailyClaimed?: number[]; // claimed day indexes this cycle
  version: number;
  updatedAt: Date;
}

const RETRY_MS = 15_000;
let players: Collection<PlayerDoc> | null = null;

// Resolves after the first attempt. When that fails it keeps trying in the background.
export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  let client: MongoClient | null = null;
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, connectTimeoutMS: 5000, socketTimeoutMS: 10_000 });
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
  } catch (err) {
    console.warn(`[db] connect failed, next try in ${RETRY_MS / 1000} s:`, (err as Error)?.name);
    client?.close().catch(() => {});
    setTimeout(connectDb, RETRY_MS).unref();
  }
}

// Null whenever Mongo is unset/unreachable: nothing can be loaded or saved right now.
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
