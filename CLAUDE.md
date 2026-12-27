# Jet Clash: server

Colyseus 0.18 + TypeScript. The client is `../Jet-clash`; the plan is `../FIGHTER_JET_PROMPT.md`. GitHub: `breeze92823/airplane-combat-backend`; ask before pushing or deploying.

- `npm start` (tsx watch, port 2567), `npm test` (mocha; one shared booted server on a free port, `test/server.ts`), `npm run loadtest` (5 scripted clients: step time, CPU, bandwidth), `npm run build`. `BOT_FILL=0` turns bots off.
- `npm test` runs one file after the other; they can also run side by side (`npx mocha -r tsx test/Sim.test.ts --exit`), each on its own port.
- **`src/shared/` is copied from the client repo**: never edit it here, edit there and run `npm run sync`. `test/Flight.test.ts` pins it with `test/flight-vectors.json`.

## How it works
- Endless play: `sim.endless`, what the room uses. `callBoss` / `endBoss` by `bossLeft`; `flown` pays every 5 minutes and pushes `minute`. `minute` and `share` events are only counted, not sent.
- Rounds: `sim.rounds`, off for now (`ROUND.on`), still tested. `endRound` pays, `startRound` respawns everybody; nothing counts or hurts while `over`. Players are `manual`: they come back on `respawn`. `hold` = an ad covers the screen; `novice` = first flight.
- Boss: `startBoss` / `stepBoss` / `hitBoss`. To bots, locks and missiles each part is a pilot-like thing (`quarry(id)`, base -1). While `sim.boss` is there nobody can hurt or lock a pilot. Health is for the people in the room when the round starts, not the bots.
- Maps: `sim.map` changes in `startRound` (`useMap`), never use a map from the module. `test/Maps.test.ts` checks every map: take-offs, stunt gates, shipping lanes, the airship's way, bot fights. `MAP=2` runs one.
- `events.ts`: the knobs Bloxity events may turn, clamped to their ranges. Rules reach the sim through `sim.knobs`, `kMove` in the flight state is the jet speed.
- Tracks (`shared/log.js`): counted as `mastery.<jet>` and `log.m<month>` in the wallet's tally, paid step by step with `paid.*` as the counter.
- `Pilot.kit` (`kitOf`): the jet and its upgrades. Changes only on the ground (`equip`, `refit`). Powers are checked by `kit.power`; duplicates have none.
- `profile.ts`: what a player owns and every rule for changing it, as a condition and an update that MongoDB runs in one step (`saves.change`). Guests get the same update in memory (`applyTo`), and what they earned, spent or not, when they sign in. `Seat.ask` answers the `shop` message.
- Missions: `SkyRoom.count` turns sim events into counts, `Wallet.payMissions` pays each once (`got` keys in the save).
- `platform.ts`: leaderboards, stats, ribbons, videos. Off without `BLOXITY_REPORT_TOKEN`. Board ids and ribbon keys are for good once deployed. A video counts only after `watched()`.
- `src/sim/world.ts` `SkySim`: the whole fight with no networking, one `step()` = 1/30 s. Guns (hitscan, spread, latency rewind capped at `REWIND_TICKS`), locks, missiles, flares, damage, takedowns, streaks, payback, bounty, assists, close calls, stunt routes, spawns. Test rules here.
- `sim.time` (s since the room opened) places the ships: pass it to `map.hits`. `npx tsx scripts/mapcheck.ts [seeds]` checks stunt gates, take-offs and bot crashes after a change to the map.
- `src/sim/bots.ts`: bots fly through the same inputs as people. They fill the room to 5 and leave one by one; an empty room has none.
- `src/rooms/SkyRoom.ts`: room `sky`, 5 players. Runs the sim, copies it into `schema/SkyState.ts` right before each 20 Hz patch (only there: changing state during a join breaks newcomers' decoding).
- Bases: every pilot, bot or human, owns one of the 5 in `map.bases` (`Pilot.base`) for as long as they stay. A joining human takes over a bot's. Everybody spawns parked there; spawn protection only counts down after take-off.
- Base guns (`fireBaseGuns`, `AA`): strangers inside 450 m of an owned base die in 2 s. They earn the owner nothing; an attacker of the last 5 s keeps the takedown. `safe(p)` = inside the own base: no damage, no locks, own weapons off. Landing (in `stepFlight`, needs `s.home`) ends parked: `service(p)` repairs and rearms.
- Duplicates: two extra `Pilot`s per player or bot, ids `<leader>/0` and `/1`, `leader` set, flown by `thinkBot` (`chooseWingTarget`, `formUp`). `players` = everybody else, `allies(a, b)` = same base, `boss(p)` = who gets the credit. `new SkySim(fill, random, 0)` turns them off in tests. `MAX_CHASERS` caps the server-flown jets after one human.
- `down` also carries `end`, `side`, `seed` and the pose (`endingOf` in shared/wreck.js): how the client shows the wreck. It must not use `sim.random`, or every seeded test changes. `hurt` and `takeDown` take `from` when the hit did not come from the attacker's own place (missiles, base guns, boss).
- `wound()` is the only place that takes health: it also notes the zone (`zones`, `zone`, shared/damage.js), which SkyRoom packs into `wounds`.
- Money (`pay`, `CASH`): takedowns and assists only, separate from the score. The same person pays 100/50/25/0 % within 5 minutes (`paidBy`, by account when there is one, and kept per room when they leave), bots always in full, the same account in two tabs nothing. The sim only counts; every `cash` event is also what the bank saves, so anything new that pays has to push one.
- Input: `input` { seq, aimYaw, aimPitch, throttle, roll, buttons, view }, one per step. `cleanInput` clamps or drops it. Each client may use one step per tick (a token bucket covers bursts), so flooding gains nothing. After 8 ticks without input the server flies on and counts `ack` up itself; after 30 the autopilot takes over. `view` is the server tick the shooter was looking at.
- To the client: `me` (private, every patch: exact flight state, `ack`, ammo, lock, warnings), private `spawn` `hit` `hurt` `bonus` `cash`, broadcast `down` `flare` `boom` `pop` (a balloon, tank or cargo shot by a person: `hitTarget`, `shared/targets.js`; bots ignore them).
- Accounts: everybody plays at once as nobody, under the server's session id; a `userId` from a client is ignored. The client's `auth` message { token } is checked with Bloxity (`identity.ts`, `BLOXITY_API_URL`), then `sim.identify` sets account and name.
- Saved Cash: `bank.ts` (one `Seat` per player in a room, one `Wallet` per account and visit) decides whose it is and when it is saved: every 60 s, on leaving, on an account change and at shutdown (`finishSaves` in app.config.ts); failures are tried again every 10 s. `saves.ts` talks to MongoDB and only ever **adds**, each payment with an id so that repeating it is harmless; never write a total. A guest's save moves to a new account once (`carriedFrom`, `movedTo`). `me.save`: "" not known yet, guest, ok, off.
- `test/fakePlayers.ts` is the database in the tests: it knows only the MongoDB operators `saves.ts` uses and throws on others. Never tried against a real MongoDB yet.
- Kept for later: `daily.ts` (rules + tests, wired up in Phase 3). The old spin wheel, leaderboards, presence and `saveProgress` are deleted; see git history.
- `deploy.yml` reads `ROOM_MAX_CLIENTS` from `src/constants.ts` as `roomSize`; never send `seatCap`.
