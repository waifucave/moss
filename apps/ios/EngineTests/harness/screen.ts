// The screen of the runner beside a phone's simulator or emulator, for the rows in which the phone watches and drives it over the real connection
// (ios-engine.yml and android-engine.yml; both platforms' harness engines use it). The engine gets the real screen helper (MOSS_E2E_SCREEN_HELPER, `moss-screen`);
// what stands on that screen is the screen harness's own card (MOSS_E2E_SCREEN_CARD, `screen-harness card`): a window that never stands still and says what
// came to it. With neither named the engine is as it was: it has no screen to share.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const core = join(resolve(import.meta.dir, "../../../.."), "packages/core");

export class ScreenHarness {
  private readonly helper = process.env.MOSS_E2E_SCREEN_HELPER;
  private readonly program = process.env.MOSS_E2E_SCREEN_CARD;
  private card?: ChildProcess;
  private came: string[] = [];
  private of: [number, number] = [0, 0];

  /** `startDaemon`'s part for the screen: nothing, without the helper. */
  async part(): Promise<{ screen?: unknown }> {
    const helper = this.helper;
    if (helper === undefined || helper === "") return {};
    const { spawnProcess } = await import(join(core, "src/screen/process"));
    const { copyHere } = await import(join(core, "src/screen/binary"));
    // On Linux the helper is told which display it is on, as the engine tells it; on a Mac it asks for none.
    const env = process.platform === "linux" ? { DISPLAY: process.env.DISPLAY ?? ":99", XDG_SESSION_TYPE: "x11" } : {};
    return { screen: { helper: { spawn: (io: unknown) => spawnProcess([helper], io, undefined, { env, logStderr: true }), copy: (clip: unknown) => copyHere(helper, clip, env) } } };
  }

  /** The card on the screen: where it is in the display's points, and how large the display is. */
  async show(): Promise<{ x: number; y: number; width: number; height: number; ofWidth: number; ofHeight: number }> {
    if (this.card === undefined) {
      if (!this.program) throw new Error("no card on this machine (MOSS_E2E_SCREEN_CARD)");
      const card = spawn(this.program, ["card"], { stdio: ["pipe", "pipe", "inherit"] });
      this.card = card;
      let rest = "", up = false;
      card.stdout!.on("data", (chunk: Buffer) => {
        const lines = (rest + chunk.toString()).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) {
          const of = /\bcard_screen=(\d+)x(\d+)/.exec(line);
          if (of !== null) this.of = [Number(of[1]), Number(of[2])];
          if (line.includes("card_up=true")) up = true;
          const one = /\bcame=(.*)$/.exec(line)?.[1];
          if (one !== undefined) { this.came.push(one); console.log(`[screen] came: ${one}`); }
        }
      });
      const end = Date.now() + 60_000;
      while (!up) {
        if (card.exitCode !== null || Date.now() > end) throw new Error("the card didn't come up");
        await Bun.sleep(100);
      }
    }
    return { x: 0, y: 0, width: 800, height: 160, ofWidth: this.of[0], ofHeight: this.of[1] };
  }

  /** What came to the card since the last time. */
  take(): string[] { const all = this.came; this.came = []; return all; }

  /** The card stands still, or moves again (the Mac's card alone knows these words): Apple's UI tests touch nothing in an app that is never at rest. */
  still(on: boolean): boolean { return this.card?.stdin?.write(on ? "still\n" : "moving\n") ?? false; }

  /** What this Mac has on its screen now, kept beside the logs for whoever reads a red row: "kept", or why not. */
  async now(): Promise<string> {
    const file = join(process.env.RUNNER_TEMP ?? tmpdir(), "moss-screen-on-engine-computer.png");
    return await new Promise((done) => execFile("/usr/sbin/screencapture", ["-x", "-t", "png", file], { timeout: 15_000 }, (e) => done(e === null ? "kept" : `not kept (${String(e.code ?? e.signal)})`)));
  }

  stop(): void { this.card?.stdin?.end(); this.card = undefined; }
}
