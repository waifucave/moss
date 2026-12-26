import { expect, test } from "bun:test";
import { enginePartsReady } from "./host-step";

test("the hosted browser row needs both the host and the agents, in either order", () => {
  const host = "[host] ready: 2 surfaces, 1 background parts, 0 tabs\n";
  const starting = "[parts] the bot side is made; starting the environment node, the browser and the agents\n";
  const agents = "[parts] the environment node, the browser and the agents are up\n";
  expect(enginePartsReady(host + starting, true)).toBe(false);
  expect(enginePartsReady(agents, true)).toBe(false);
  expect(enginePartsReady(host + starting + agents, true)).toBe(true);
  expect(enginePartsReady(agents + host, true)).toBe(true);
  expect(enginePartsReady(starting)).toBe(false);
  expect(enginePartsReady(agents)).toBe(true);
});
