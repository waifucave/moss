// Each engine is told while a live screen is watched there: the computer whose screen it is, and the one whose window shows it. What plugins start by
// themselves makes room for it (plugin-host/start-line.ts). Two engines on the in-memory link network, the watched one's helper a fake.
import { afterEach, expect, test } from "bun:test";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { mountScreen } from "../../src/screen";
import { callsAsPerson, servesPerson } from "../person-there";
import { flush, until } from "./fakes";
import { grantingHelper } from "./permissions-fake";

const stops: (() => void)[] = [];
afterEach(() => { for (const s of stops.splice(0).reverse()) s(); });

function world() {
  const net = new FakeLinkNetwork(), here = net.endpoint("A"), there = net.endpoint("B"), told: string[] = [];
  const studio = mountScreen({ transport: there, helper: { spawn: grantingHelper({ grants: { screenRecording: true, accessibility: true } }).spawn }, live: (on) => told.push(`Studio ${on}`) });
  servesPerson(there, studio.handlers);
  const deviceOf = (name: string) => (name === "Studio" ? "B" : undefined);
  const desk = mountScreen({ transport: here, helper: { unavailable: "none here" }, remote: { deviceOf, call: callsAsPerson(here, deviceOf) }, live: (on) => told.push(`Desk ${on}`) });
  stops.push(() => { desk.close(); studio.close(); });
  return { told, remote: desk.remote! };
}

test("both are told as the watching begins and as it ends", async () => {
  const w = world(), { session } = await w.remote.watch(1, { computer: "Studio", display: 1 });
  expect([...w.told].sort()).toEqual(["Desk true", "Studio true"]);
  w.remote.stop(1, session);
  await until(() => w.told.includes("Studio false"));
  expect(w.told.slice(2).sort()).toEqual(["Desk false", "Studio false"]);
});

test("a small preview is no live screen", async () => {
  const w = world();
  await w.remote.watch(1, { computer: "Studio", display: 1, preview: true });
  await flush();
  expect(w.told).not.toContain("Desk true");
  expect(w.told).not.toContain("Studio true");
});
