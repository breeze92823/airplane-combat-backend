import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { installRoomReporter } from "./legion-room-reporter.js";
import { startEvents } from "./events.js";
import { startPlatform } from "./platform.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567).
await listen(app);
startPlatform(); // likewise
startEvents(); // likewise
installRoomReporter(); // no-op outside a Legion deployment
