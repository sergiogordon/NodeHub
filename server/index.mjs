import { startBffServer } from "./bff.mjs";

const { port, host } = await startBffServer();
console.log(`UNO dashboard BFF listening on http://${host}:${port}`);
