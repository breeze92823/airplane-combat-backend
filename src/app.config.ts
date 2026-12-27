import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { finishSaves } from "./bank.js";
import { flushPlatform } from "./platform.js";
import { SkyRoom } from "./rooms/SkyRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";

const server = defineServer({
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    sky: defineRoom(SkyRoom),
  },

  express: (app) => {
    // Readiness/liveness probe required by Bloxity Legion: keep it instant.
    app.get("/health", (_req, res) => {
      res.sendStatus(200);
    });

    // Bloxity injects CLIENT_ORIGIN in deployed environments; wildcard
    // remains for local dev where the var isn't set.
    app.use(cors({
      origin: process.env.CLIENT_ORIGIN || "*",
    }));

    // Dev-only tooling -- never expose in production.
    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  },
});

// Everybody has left their room by now; their last Cash may still be on its way to the database.
server.onShutdown(async () => {
  await Promise.all([finishSaves(), flushPlatform()]);
});

export default server;
