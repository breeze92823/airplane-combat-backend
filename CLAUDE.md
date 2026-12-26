# Jet Clash: server

Colyseus 0.18 + TypeScript. The client is `../Jet-clash`; the plan is `../FIGHTER_JET_PROMPT.md`. GitHub: `breeze92823/airplane-combat-backend`; ask before pushing or deploying.

- `npm start` (tsx watch, port 2567), `npm test` (mocha; one shared booted server on a free port, `test/server.ts`), `npm run loadtest` (5 scripted clients: step time, CPU, bandwidth), `npm run build`. `BOT_FILL=0` turns bots off.
- **`src/shared/` is copied from the client repo**: never edit it here, edit there and run `npm run sync`. `test/Flight.test.ts` pins it with `test/flight-vectors.json`.

## How it works
- `src/sim/world.ts` `SkySim`: the whole fight with no networking, one `step()` = 1/30 s. Guns (hitscan, spread, latency rewind capped at `REWIND_TICKS`), locks, missiles, flares, damage, takedowns, streaks, payback, bounty, assists, close calls, stunt routes, spawns. Test rules here.
- `sim.time` (s since the room opened) places the ships: pass it to `map.hits`. `npx tsx scripts/mapcheck.ts [seeds]` checks stunt gates, take-offs and bot crashes after a change to the map.
- `src/sim/bots.ts`: bots fly through the same inputs as people. They fill the room to 5 and leave one by one; an empty room has none.
- `src/rooms/SkyRoom.ts`: room `sky`, 5 players. Runs the sim, copies it into `schema/SkyState.ts` right before each 20 Hz patch (only there: changing state during a join breaks newcomers' decoding).
- Bases: every pilot, bot or human, owns one of the 5 in `map.bases` (`Pilot.base`) for as long as they stay. A joining human takes over a bot's. Everybody spawns parked there; spawn protection only counts down after take-off.
- Base guns (`fireBaseGuns`, `AA`): strangers inside 450 m of an owned base die in 2 s. They earn the owner nothing; an attacker of the last 5 s keeps the takedown. `safe(p)` = inside the own base: no damage, no locks, own weapons off. Landing (in `stepFlight`, needs `s.home`) ends parked: `service(p)` repairs and rearms.
- Duplicates: two extra `Pilot`s per player or bot, ids `<leader>/0` and `/1`, `leader` set, flown by `thinkBot` (`chooseWingTarget`, `formUp`). `players` = everybody else, `allies(a, b)` = same base, `boss(p)` = who gets the credit. `new SkySim(fill, random, 0)` turns them off in tests. `MAX_CHASERS` caps the server-flown jets after one human.
- Money (`pay`, `CASH`): takedowns and assists only, separate from the score. The same person pays 100/50/25/0 % within 5 minutes (`paidBy`), bots always in full. Lives in the sim, so it ends with the session until Phase 2 saves it.
- Input: `input` { seq, aimYaw, aimPitch, throttle, roll, buttons, view }, one per step. `cleanInput` clamps or drops it. Each client may use one step per tick (a token bucket covers bursts), so flooding gains nothing. After 8 ticks without input the server flies on and counts `ack` up itself; after 30 the autopilot takes over. `view` is the server tick the shooter was looking at.
- To the client: `me` (private, every patch: exact flight state, `ack`, ammo, lock, warnings), private `spawn` `hit` `hurt` `bonus` `cash`, broadcast `down` `flare` `boom` `pop` (a balloon, tank or cargo shot by a person: `hitTarget`, `shared/targets.js`; bots ignore them).
- Identity: **none yet**. Ids are the server's session ids; a `userId` from a client is ignored. Phase 2 adds token verification and saves.
- Kept for later: `db.ts` (connects, nothing uses it yet) and `daily.ts` (rules + tests, wired up in Phase 3). The old spin wheel, leaderboards, presence and `saveProgress` are deleted; see git history.
- `deploy.yml` reads `ROOM_MAX_CLIENTS` from `src/constants.ts` as `roomSize`; never send `seatCap`.
