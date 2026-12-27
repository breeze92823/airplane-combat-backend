import { randomUUID } from "node:crypto";

import { getPlayers, type PlayerDoc } from "./db.js";
import { readSave, type Change, type Save } from "./profile.js";

// Cash in the database. Saves only ever add ("+340"), never write a total: two tabs or two servers
// with the same player cannot erase each other's money, and a failed load cannot wipe a save.
// Everything here throws when the database does not answer; bank.ts tries again.

const RECENT = 20; // payment ids kept per player

function collection() {
  const c = getPlayers();
  if (!c) throw new Error("no database");
  return c;
}
const isDuplicate = (err: any) => err?.code === 11000;

// The player's save. An account without a save starts from the first guest in `carriedFrom` that has
// one nobody has used yet.
export async function loadSave(id: string, name: string, carriedFrom: string[] = []): Promise<Save> {
  const c = collection();
  const mine = await c.findOne({ _id: id });
  if (mine?.movedTo) {
    // A guest whose save went to an account, playing as a guest again: a new start.
    await c.updateOne({ _id: id, movedTo: mine.movedTo }, { $set: { cash: 0, xp: 0, crates: 0, jets: [], looks: [], up: {}, look: {}, jet: "sparrow" }, $unset: { movedTo: "" } });
    return readSave({ got: mine.got, dailyDay: mine.dailyDay, dailyLast: mine.dailyLast, dailyClaimed: mine.dailyClaimed });
  }
  if (mine) return readSave(mine);
  for (const guest of carriedFrom) {
    // Marked first, so it can never go to two accounts. Our own mark means we were interrupted: go on.
    const from = await c.findOneAndUpdate(
      { _id: guest, $or: [{ movedTo: { $exists: false } }, { movedTo: id }] },
      { $set: { movedTo: id } },
      { returnDocument: "after" },
    );
    if (!from) continue;
    const { movedTo, recent, movedFrom, ...rest } = from;
    const doc: PlayerDoc = { ...rest, _id: id, username: name, movedFrom: guest, version: 1, updatedAt: new Date() };
    try {
      await c.insertOne(doc);
      return readSave(doc);
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      // Another tab was faster. Unless it used this very guest, give the guest their save back.
      const now = await c.findOne({ _id: id });
      if (now?.movedFrom !== guest) await c.updateOne({ _id: guest, movedTo: id }, { $unset: { movedTo: "" } });
      return readSave(now);
    }
  }
  return readSave(null);
}

// Adds a payment (Cash, and as much XP) and returns the new save. Repeating it with the same payment id
// changes nothing. more: other numbers to add; counts: mission progress, which is simply replaced.
export async function addCash(id: string, name: string, amount: number, payment: string, more: Record<string, number> = {}, counts?: unknown, best: Record<string, number> = {}): Promise<Save> {
  const c = collection();
  for (let tries = 0; ; tries++) {
    try {
      const doc = await c.findOneAndUpdate(
        { _id: id, recent: { $ne: payment } },
        {
          $inc: { cash: amount, xp: amount, ...more },
          $set: { username: name, updatedAt: new Date(), ...(counts ? { counts } : {}) },
          $setOnInsert: { version: 1 },
          ...(Object.keys(best).length ? { $max: best } : {}),
          $push: { recent: { $each: [payment], $slice: -RECENT } },
        },
        { upsert: true, returnDocument: "after" },
      );
      return readSave(doc);
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      // The save exists but did not match: this payment is already in it. Or two first saves met.
      const doc = await c.findOne({ _id: id });
      if (doc?.recent?.includes(payment)) return readSave(doc);
      if (tries >= 3) throw err;
    }
  }
}

// Takes `amount` out of a guest's save, to hand it to the account they signed in to. False when it is
// not there (any more), for example because the whole save already moved.
export async function takeFromGuest(guest: string, amount: number): Promise<boolean> {
  const res = await collection().updateOne({ _id: guest, movedTo: { $exists: false }, cash: { $gte: amount } }, { $inc: { cash: -amount, xp: -amount } });
  return res.modifiedCount === 1;
}

// One atomic change. Null when its condition no longer holds: nothing happened.
export async function change(id: string, { when, update }: Change): Promise<Save | null> {
  const doc = await collection().findOneAndUpdate({ _id: id, ...when }, update as any, { returnDocument: "after" });
  return doc && readSave(doc);
}

export const newPaymentId = () => randomUUID();
