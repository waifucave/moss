// A bot that works on this environment's screen, for the phones' harness: only its model and the program that takes its pictures (OpenSky) are played. Told "work
// on the screen" it looks and acts twice a second, through the same calls of the engine's as a real one's (`BotScreens`), until the person has the screen: an
// act is refused then, and it stops. What the engine tells it when it gets the screen back is a turn, and it goes on.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../../..");
const { FakeHelper, configFrame, frameBytes } = await import(join(repo, "packages/core/test/screen/fakes")) as typeof import("../../../../packages/core/test/screen/fakes");
type Screens = Pick<import("../../../../packages/core/src/screen/bot-screen").BotScreens, "began" | "acted" | "looked" | "held" | "callOver">;

export const WORK = "work on the screen";
/** What it is told once it has the screen again (`screenGivenBackText`). */
const GOES_ON = "gave the screen of";

/** The screen helper's stand-in, which sends a picture every 100 ms once it is asked to. */
class ShownHelper extends FakeHelper {
  constructor() {
    super();
    let key = true, at = 0;
    const t = setInterval(() => {
      if (!this.running) { key = true; return; }
      if (key) this.video(configFrame());
      this.video(frameBytes(key, (at += 100_000)));
      key = false;
    }, 100);
    (t as { unref?: () => void }).unref?.();
  }
}

export class BotScreenHarness {
  readonly helper = new ShownHelper();
  readonly #bots = new Map<string, string | undefined>();
  readonly #picture = readFileSync(join(repo, "plugins/moss/plugins/opensky/assets/icon.png")).toString("base64");
  #acted = 0;
  #finished = false;
  #refused = 0;
  /** When the first picture was there. */
  #first = 0;

  /** From here on this one works on the screen when it is told to: a bot in its conversation, or a coding session (no bot). */
  of(session: string, bot?: string): void { this.#bots.set(session, bot); }
  /** What it does there now is done: its turn ends by itself. */
  finish(): void { this.#finished = true; }
  acts(): { acted: number; refused: number; first: number } { return { acted: this.#acted, refused: this.#refused, first: this.#first }; }

  /** A turn of the bot's, when it is about the screen; false: it is another turn. */
  async turn(input: { from?: string; text?: string }, o: { session: string; screens: Screens; signal: AbortSignal; record(e: { type: string; text: string }): void }): Promise<boolean> {
    const bot = this.#bots.get(o.session), text = String(input.text ?? ""), again = text.includes(GOES_ON) && text.includes("back");
    if (!this.#bots.has(o.session) || (text.trim() !== WORK && !again)) return false;
    this.#finished = false;
    if (!again) this.#first = 0;
    for (let n = 0; n < 240 && !o.signal.aborted && !this.#finished; n++) {
      // As the engine does it for a real one: the call begins, its act is let through or refused, and what it saw is told.
      if (o.screens.held(bot, o.session)) {
        this.#refused += 1;
        o.record({ type: "assistant_message", text: "You have the screen now." });
        return true;
      }
      o.screens.began(o.session, again ? "Going on in Notes" : "Writing in Notes");
      o.screens.acted(bot, o.session, { on: "app", app: "Notes" });
      o.screens.looked(o.session, { app: "Notes", pointer: { x: 0.25, y: 0.5 }, image: this.#picture });
      this.#acted += 1;
      this.#first ||= Date.now();
      if (again && n === 3) break;
      await Bun.sleep(500);
    }
    o.screens.callOver(o.session);
    o.record({ type: "assistant_message", text: again ? "I went on." : "I am done." });
    return true;
  }
}
