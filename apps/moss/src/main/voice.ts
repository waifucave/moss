// MOSS's own microphone button and talk key (spec §6.6, §6.10, R8, item 113): they run the active voice plugin's talk
// command, held (down, then up or cancel), from MOSS's MAIN process through the engine (`command.run` with `held`,
// which only the app's own main process sends). The recording and the playback run in the voice plugin's background
// parts on the background host: MOSS opens no microphone, records nothing and plays nothing, and no plugin key binding
// applies in its window.
//
// Which command that is comes from the plugins' own declarations, never a name in MOSS (`talkCommandOf`): the active
// filler of the voice point (the platform's one-at-a-time `Voice` picker, `point.active.list`), and that filler's
// plugin's held command (`command.list`, `hold: true`); where the active filler declares none (a mode that only speaks
// and hears another way), the held command of the plugin that declares the voice point. With neither, the microphone
// says why and does nothing.
//
// The window's button says "down" and "up"; main takes a "down" only right after its own press record saw the person
// press in the window (a script can't hold the microphone open). The talk key is Ctrl+Shift+Space anywhere in the
// window, read in main's own `before-input-event` (its repeats are no new press).

/** The voice point (§6.6): the one-at-a-time point whose active filler is the voice bots speak and listen with. Its name
 *  is the platform's (MOSS Voice declares it); MOSS reads which plugin fills it, never which command to run. */
export const VOICE_POINT = "moss.voice.modes";

export type Held = "down" | "up" | "cancel";

/** The talk command, or why there is none, in words the window shows. */
export type TalkCommand = { command: string; pluginId: string } | { why: string };

interface PointRow { point: string; declaredBy: "core" | string; active?: { pluginId: string } }
interface CommandRow { name: string; pluginId: string; hold?: true }

/** The talk command from the plugins' declarations (above). */
export function talkCommandOf(points: readonly PointRow[] | undefined, commands: readonly CommandRow[] | undefined): TalkCommand {
  if (points === undefined || commands === undefined) return { why: "Voice is still starting. Try again in a moment." };
  const voice = points.find((p) => p.point === VOICE_POINT);
  if (voice === undefined) return { why: "No voice plugin is on, so there's nothing to talk to. Turn one on in Plugins." };
  const held = (pluginId: string | undefined) => pluginId === undefined ? undefined : commands.find((c) => c.pluginId === pluginId && c.hold === true);
  const found = held(voice.active?.pluginId) ?? held(voice.declaredBy === "core" ? undefined : voice.declaredBy);
  if (found === undefined) return { why: "Your voice plugin can't take what you say. Choose another in Plugins." };
  return { command: found.name, pluginId: found.pluginId };
}

export interface KeyInput {
  type: string;
  code?: string;
  key?: string;
  control?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  isAutoRepeat?: boolean;
}

/** Whether a key event is the talk key: Ctrl+Shift+Space (no other modifier). */
export function isTalkKey(input: KeyInput): boolean {
  return input.code === "Space" && input.control === true && input.shift === true && input.alt !== true && input.meta !== true;
}

export class Talk {
  /** Whom the hold is for: it names one bot, from its press to its end. */
  private bot: string | undefined;
  /** What was said is being written down: no other hold begins yet, or its words could not be told from these. */
  private writing = false;
  /** A press made meanwhile: it begins as soon as those words are written, if it is still held then. */
  private next: { how: "button" | "key"; bot: string } | undefined;
  /** Whose press was let go before that: told to hold again. */
  private missed: string | undefined;

  /** `wait`: what to say of a press made while the last words are still being written down ("over": nothing more). */
  constructor(private readonly run: (held: Held, bot: string) => Promise<boolean>, private readonly log: (line: string) => void = () => {}, private readonly wait: (bot: string, waited: "held" | "let-go" | "over") => void = () => {}) {}

  get holding(): boolean {
    return this.bot !== undefined || this.next !== undefined;
  }

  /** There is something to say of a waiting press: the writing's own line gives way to it. */
  get waiting(): boolean {
    return this.next !== undefined || this.missed !== undefined;
  }

  /** `bot`: whose conversation is shown; where none is, there is nobody to talk to. */
  down(how: "button" | "key", bot: string | undefined): void {
    if (this.bot !== undefined || this.next !== undefined || bot === undefined) return;
    if (this.writing) {
      this.next = { how, bot };
      this.missed = undefined;
      this.log(`voice: talk held (${how}) while the last words are written: it begins after`);
      this.wait(bot, "held");
      return;
    }
    this.bot = bot;
    this.log(`voice: talk held (${how})`);
    void this.run("down", bot).then((ok) => {
      if (!ok) {
        this.bot = undefined;
        this.log("voice: the talk command didn't run (no voice plugin's talk command, or the engine didn't take it)");
      }
    });
  }

  up(): void {
    if (this.next !== undefined) {
      this.missed = this.next.bot;
      this.next = undefined;
      this.wait(this.missed, "let-go");
      return;
    }
    if (this.bot === undefined) return;
    const bot = this.bot;
    this.bot = undefined;
    this.writing = true;
    void this.run("up", bot).finally(() => this.written());
  }

  /** The window lost the focus or closed mid-hold: the recording is dropped, nothing is sent. */
  cancel(): void {
    if (this.next !== undefined) {
      const { bot } = this.next;
      this.next = undefined;
      this.wait(bot, "over");
      return;
    }
    if (this.bot === undefined) return;
    const bot = this.bot;
    this.bot = undefined;
    // The system may be asking for the microphone, which takes the focus: how that ends is waited for too.
    this.writing = true;
    void this.run("cancel", bot).finally(() => this.written());
  }

  private written(): void {
    this.writing = false;
    const { next, missed } = this;
    this.next = this.missed = undefined;
    const told = next?.bot ?? missed;
    if (told !== undefined) this.wait(told, "over");
    if (next !== undefined) this.down(next.how, next.bot);
  }
}
