// This MOSS and an older one (a real one: its own source, in the folder MOSS_OLDER names) watch each other's screen: each side's own calls, schemas and host,
// on the in-memory link and a helper that speaks the wire. Printed as rows; anything else than what an older one always had ends it in red.
//   MOSS_OLDER=<a checkout of the older commit, its packages in place> bun packages/core/test/screen/older.row.ts
import { join } from "node:path";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { AppDuplex, FakeHelper, configFrame, frameBytes, until } from "./fakes";

const root = process.env.MOSS_OLDER;
if (root === undefined || root === "") throw new Error("MOSS_OLDER names no older MOSS");
const here = join(import.meta.dir, "../..");
type Tree = { screen: typeof import("../../src/screen"); remote: typeof import("../../src/screen/remote"); there: typeof import("../person-there"); protocol: typeof import("@waifucave/moss-protocol") };
const tree = async (core: string): Promise<Tree> => ({ screen: await import(join(core, "src/screen")), remote: await import(join(core, "src/screen/remote")), there: await import(join(core, "test/person-there")), protocol: await import(join(core, "../protocol/src/index.ts")) });
const newer = await tree(here), older = await tree(join(root, "packages/core"));
if ("SCREEN_CODECS" in older.protocol) throw new Error("the older MOSS knows `codecs` already: nothing would be shown");

let red = false;
const row = (what: string, got: unknown, want: unknown): void => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) red = true;
  console.log(`[screen] older ${what}=${ok}${ok ? "" : ` got ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
};
const START = { op: "start", display: 1, maxKbps: 20000, fps: 60, window: 8 };

/** The app on `a` watches the computer on `b`. */
async function watch(name: string, a: Tree, b: Tree, codecs?: string[]): Promise<void> {
  const net = new FakeLinkNetwork(), at = net.endpoint("A"), bt = net.endpoint("B"), helper = new FakeHelper();
  const host = b.screen.mountScreen({ transport: bt, helper: { spawn: helper.spawn } });
  b.there.servesPerson(bt, host.handlers);
  const device = (c: string): string | undefined => (c === "Studio" ? "B" : undefined);
  const remote = new a.remote.ScreenRemote({ transport: at, deviceOf: device, call: a.there.callsAsPerson(at, device) });
  const answer = await remote.watch(1, { computer: "Studio", display: 1, window: 8, ...(codecs !== undefined ? { codecs } : {}) });
  const view = new AppDuplex();
  remote.attach(answer.session, view);
  helper.video(configFrame());
  helper.video(frameBytes(true, 1));
  await until(() => view.kinds().length >= 2, 5000);
  row(`${name}_asks_the_helper_as_before`, helper.ops("start"), [START]);
  row(`${name}_answer`, [answer.window, answer.mode, answer.relayed], [8, undefined, undefined]);
  row(`${name}_pictures_to_the_byte`, view.frames().slice(0, 2).map((f) => Buffer.from(f).toString("base64")), [configFrame(), frameBytes(true, 1)].map((f) => Buffer.from(f).toString("base64")));
  // A phone asks the method itself, with what it names.
  const phone = b.protocol.SCREEN_LINK_METHODS.screenWatch.params.safeParse({ display: 1, ...(codecs !== undefined ? { codecs } : {}) });
  row(`${name}_phone_call_taken`, phone.success, true);
  remote.close();
  host.close();
}

await watch("newer_app_older_engine", newer, older, ["hevc", "h264-high"]);
await watch("older_app_newer_engine", older, newer);
await watch("newer_app_naming_nothing_newer_engine", newer, newer);
console.log(`[screen] older done=${!red}`);
process.exit(red ? 1 : 0);
