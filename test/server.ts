import { createServer } from "node:net";

import { ColyseusTestServer } from "@colyseus/testing";

import appConfig from "../src/app.config.js";

// One test server for every test file: booting appConfig twice in one mocha run breaks the second
// boot. Mocha's --exit tears it down at the end.
let server: Promise<ColyseusTestServer<typeof appConfig>> | null = null;
export const testServer = () => (server ??= start());

async function start() {
  await appConfig.listen(await freePort()); // boot() of the testing library always takes port 2568
  return new ColyseusTestServer<typeof appConfig>(appConfig as any);
}

// A port nobody uses: on a fixed one, a game still open in a browser tab reconnects into the tests'
// rooms, and two test runs cannot go side by side.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
