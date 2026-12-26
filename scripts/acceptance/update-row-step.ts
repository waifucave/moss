// "Relaunch to update" in MOSS Code's sidebar, in the running app: the real updater reads a feed this file serves from 127.0.0.1 (its update file
// signed with a key made for the run), downloads the update and checks it, and the window's own row does the rest. Nothing is installed: the
// app's feed seam ends the app where the install would be (packages/app-release/src/test-feed.ts, MOSS_TEST_UPDATE_INSTALLS_NOTHING).
//
// What it proves: the row comes with the update and is there again after the window loads anew; while the person uses the computer an idle engine
// installs nothing; a press while an agent works says what it waits for and cuts nothing off; when the agent is through, the app tells the
// engine it leaves for the update, the engine goes, and the app gets to the install. What it does NOT prove: the install and the new app opening.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatUpdateInfo } from "../release/lib";
import { feedInfo } from "../try/feed-make";
import { generateFeedKey, signFeed } from "../../packages/update-feed/src/index";
import type { Cdp } from "./cdp";
import { FEED_SEAM_MARKER, serveFeed } from "./feed-update-step";

export const UPDATE_ROW_STEP = "a downloaded update: the row over the account says Relaunch to update, also after the window loads anew; nothing restarts by itself while the person is there; pressed while an agent works it says so and waits, and then the app leaves for the install";

export const ROW_WORDS = { ready: "Relaunch to update", waiting: "Waiting for 1 agent" } as const;
const VERSION = "99.0.0";
/** Each system's own download, by the ending its updater looks for; none is a program. */
const DOWNLOADS = { "-mac": "update.zip", "-linux": "update.AppImage", "-linux-arm64": "update.AppImage", "": "update.exe" } as const;

export interface UpdateRowCtx {
  /** A new folder of the row's own, for the feed and its key. */
  folder: string;
  rpc: { request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> };
  session(): Promise<string>;
  /** Whether the fake model was asked for the turn with this tag. */
  asked(tag: string): boolean;
  open(env: Record<string, string>): Promise<Cdp>;
  appearance(scheme: "light" | "dark" | "system"): void;
  running(): { app: boolean; engine: boolean };
  log(): string;
  until<T>(what: string, timeoutMs: number, probe: () => Promise<T | undefined> | T | undefined, everyMs?: number): Promise<T>;
  fail(detail: string): never;
}

/** The feed's folder: one small file for each system, its update file under both channels' names, signed. Returns the public key. */
export function writeFeed(folder: string): { dir: string; key: string } {
  const dir = join(folder, "feed");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The run's own pair, never in a file.
  const { privateKey, publicKey } = generateFeedKey();
  for (const [os, name] of Object.entries(DOWNLOADS)) {
    const bytes = new TextEncoder().encode(`${name}: not a program, the acceptance's own\n`.repeat(200));
    writeFileSync(join(dir, name), bytes);
    for (const channel of ["latest", "beta"]) {
      const file = `${channel}${os}.yml`, text = formatUpdateInfo(feedInfo(VERSION, name, bytes));
      writeFileSync(join(dir, file), text);
      writeFileSync(join(dir, `${file}.sig`), signFeed(file, new TextEncoder().encode(text), privateKey));
    }
  }
  return { dir, key: publicKey };
}

interface Row { session: string; words: string; x: number; y: number; pressable: boolean; width: number }
const ROW_JS = `(() => { const e = document.querySelector('.cl-sidebar__update'); if (!e) return null; const r = e.getBoundingClientRect(), side = document.querySelector('.cl-sidebar').getBoundingClientRect(); return JSON.stringify({ words: e.textContent, pressable: e.getAttribute('aria-disabled') !== 'true', x: r.x + r.width / 2, y: r.y + r.height / 2, width: Math.ceil(side.right) }); })()`;

async function rowOf(cdp: Cdp): Promise<Row | undefined> {
  for (const d of await cdp.documents()) {
    const v = await cdp.evaluate(d.session, ROW_JS).catch(() => null);
    if (typeof v === "string") return { session: d.session, ...(JSON.parse(v) as Omit<Row, "session">) };
  }
  return undefined;
}

/** The window's own line and quiet grey, as the sidebar has them. */
const COLOURS_JS = `(() => { const e = document.querySelector('.cl-sidebar__footer'); if (!e) return null; const s = getComputedStyle(e); return ['--moss-color-hairline', '--moss-color-text-muted'].map((n) => s.getPropertyValue(n).trim()).join(' ') + ' ' + s.borderTopColor; })()`;

/** The sidebar's foot, 104 high as in the picture it is held to, at two pixels a point, into the job's log. */
async function picture(cdp: Cdp, row: Row, name: string): Promise<void> {
  const page = cdp.mainPage();
  if (page === undefined) return;
  const high = Number(await cdp.evaluate(page, "innerHeight"));
  const r = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { x: 0, y: high - 104, width: row.width, height: 104, scale: 2 } }, page);
  const png = Buffer.from(r.data, "base64");
  console.error([`@@BEGIN update-row ${name}.png ${png.length} ${createHash("sha256").update(png).digest("hex")}`, ...(png.toString("base64").match(/.{1,3000}/g) ?? []).map((l) => `@@D ${l}`), `@@END update-row ${name}.png`].join("\n"));
}

export async function updateRowStep(c: UpdateRowCtx): Promise<string> {
  const { until, fail } = c;
  const feed = writeFeed(c.folder), served = await serveFeed(feed.dir);
  let cdp: Cdp | undefined;
  try {
    const from = c.log().length, said = () => c.log().slice(from);
    const updaterSaid = () => said().split("\n").filter((l) => /updater/.test(l)).slice(-5).join(" | ").slice(0, 600);
    // Somebody is at this computer: the system's idle time would say otherwise on a runner.
    cdp = await c.open({ MOSS_TEST_UPDATE_FEED_URL: served.url, MOSS_TEST_UPDATE_FEED_KEY: feed.key, MOSS_TEST_UPDATE_INSTALLS_NOTHING: "1", MOSS_TEST_IDLE_SECONDS: "0" });
    const win = cdp;
    const shows = (words: string, ms: number) => until(`the sidebar's row to say "${words}"`, ms, async () => { const r = await rowOf(win); return r?.words === words ? r : undefined; }, 300)
      .catch(async (e: unknown) => fail(`${e instanceof Error ? e.message : String(e)} (it says ${JSON.stringify((await rowOf(win).catch(() => undefined))?.words ?? "nothing")}; the feed served ${served.requests.map((q) => `${q.path} ${q.status}`).join(", ") || "nothing"}; the app: ${updaterSaid()})`));
    const first = await shows(ROW_WORDS.ready, 120_000);
    if (!said().includes(`${FEED_SEAM_MARKER}: ${VERSION} downloaded and checked`)) fail(`the row is there, but the app never said it checked the update: ${updaterSaid()}`);
    if (!/waits for the person: this computer is in use/.test(said()) || !c.running().app) fail(`an idle engine and a person at the computer: the app didn't wait for the press: ${updaterSaid()}`);
    const inBoth = async (state: string): Promise<void> => {
      for (const scheme of ["light", "dark"] as const) {
        c.appearance(scheme);
        await Bun.sleep(1_500);
        await picture(win, (await rowOf(win)) ?? first, `${state}-${scheme}`);
      }
    };
    await inBoth("ready");
    const switched = await win.evaluate(first.session, COLOURS_JS);
    // The window's page loads anew.
    const page = win.mainPage();
    if (page === undefined) fail("no main window page to load anew");
    await win.send("Page.reload", {}, page);
    await Bun.sleep(2_000);
    const again = await shows(ROW_WORDS.ready, 60_000);
    const loaded = await win.evaluate(again.session, COLOURS_JS);
    if (typeof switched !== "string" || switched !== loaded) fail(`the window's line and quiet grey are others after a switch to dark (${String(switched)}) than after the window loaded in dark (${String(loaded)})`);

    const session = await c.session(), tag = `ACCEPTANCE-SLOW-${createHash("sha256").update(String(from)).digest("hex").slice(0, 6).toUpperCase()}`;
    await c.rpc.request("session.send", { id: session, message: { text: `${tag} keep going`, clientMessageId: crypto.randomUUID() } }, 30_000);
    await until("the turn to be running", 60_000, () => (c.asked(tag) ? true : undefined), 200);
    const ready = await shows(ROW_WORDS.ready, 30_000);
    await win.click(ready.session, ready.x, ready.y);
    const waiting = await shows(ROW_WORDS.waiting, 30_000);
    if (waiting.pressable) fail("the row that waits can still be pressed");
    await inBoth("waiting");
    await Bun.sleep(2_000);
    const now = c.running();
    if (!now.app || !now.engine) fail(`pressed while an agent worked, and ${now.app ? "the engine" : "the app"} went: ${updaterSaid()}`);

    await c.rpc.request("session.interrupt", { id: session });
    await until("the app to leave for the install", 90_000, () => (said().includes(`${FEED_SEAM_MARKER}: nothing is installed; the app ends here`) && !c.running().app ? true : undefined), 300)
      .catch((e: unknown) => fail(`${e instanceof Error ? e.message : String(e)}: ${updaterSaid()}`));
    if (c.running().engine) fail("the app left for the install and its engine still runs");
    return `the update ${VERSION} was read, downloaded and checked from ${served.url}; "${ROW_WORDS.ready}" showed, and again after the window loaded anew; with the engine idle and a person there nothing installed; pressed while an agent worked it said "${ROW_WORDS.waiting}" and both kept running; when the agent was through, the engine stopped and the app got to the install (a stand-in: nothing is installed)`;
  } finally {
    cdp?.close();
    await served.close();
  }
}
