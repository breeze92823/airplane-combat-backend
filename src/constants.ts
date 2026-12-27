// Server settings. Gameplay numbers are in shared/tuning.js.

// The game on Bloxity (the client's GAME_SLUG): token checks are made for it.
export const GAME_SLUG = "airplane-combat";

// Players per room, one home base each: always the same number as BASE.count in shared/tuning.js, which
// test/Room.test.ts checks before every deploy. deploy.yml reads this line and sends it as `roomSize`.
export const ROOM_MAX_CLIENTS = 5;

export const NAME_MAX = 20; // display name length

// Inputs come at 30/s; the slack covers bursts after a network hiccup. Past it Colyseus drops the client.
export const MESSAGES_PER_SECOND = 120;
export const MAX_PAYLOAD_BYTES = 4 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may come back to the same jet.
export const RECONNECT_SECONDS = 20;

// Daily Reward (daily.ts, wired up again in Phase 3): days in one calendar cycle.
export const DAILY_DAYS = 7;
