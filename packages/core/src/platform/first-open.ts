// Whether macOS still has to ask the person about a program before its first start ("“claude” is an app downloaded from the Internet. Are you
// sure you want to open it?"). A start brings that window up, over whatever is on the screen, and hangs behind it. So what MOSS starts by itself
// (a usage reader, an agent's version, its list of models) looks here first and leaves such a program alone. What the person asks for goes ahead:
// then the question is theirs to answer.
//
// Only read, never changed: MOSS doesn't set, clear or approve anything, and starts the program no other way.
//
// What is read: `com.apple.quarantine`, on the file behind any links. Its value is `<flags>;<time>;<who downloaded it>;<id>`, the flags in hex.
// Apple's public headers name the attribute's properties (LaunchServices/LSQuarantine.h) but not the flags; Apple's own WebKit does
// (Source/WebCore/PAL/pal/spi/mac/QuarantineSPI.h): `QTN_FLAG_USER_APPROVED = 0x0040`, the person has said yes. Homebrew, which marks what it
// downloads, reads the same bit (Library/Homebrew/cask/quarantine.rb, `USER_APPROVED_FLAG`).
//
// Only a clear mark without that yes keeps a program from being started: no mark, one that can't be read or understood, or another system, and it
// starts as ever.
import { stat } from "node:fs/promises";
import { realPathOf } from "./find-program";

export const QUARANTINE = "com.apple.quarantine";
/** `QTN_FLAG_USER_APPROVED`. */
export const USER_APPROVED = 0x0040;

/** Whether a mark says that macOS still has to ask. */
export function markAsks(value: string | undefined): boolean {
  const flags = /^([0-9a-f]{1,8});/i.exec(value?.trim() ?? "")?.[1];
  return flags !== undefined && (parseInt(flags, 16) & USER_APPROVED) === 0;
}

/** A file's mark, or undefined where it has none or it can't be read. */
export type MarkReader = (path: string) => Promise<string | undefined>;

/** By macOS's own program, so a folder on a drive that answers late holds no thread of the engine's. */
export const readMark: MarkReader = async (path) => {
  try {
    const p = Bun.spawn(["/usr/bin/xattr", "-p", QUARANTINE, path], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
    const [text, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return code === 0 ? text : undefined;
  } catch {
    return undefined;
  }
};

/** The system's own programs: never downloaded. */
const SYSTEMS = /^\/(usr\/(bin|sbin|libexec)|bin|sbin|System)\//;
/** The app a file lies in (the outermost one): its parts carry the mark of the download each, and macOS keeps the person's yes on the app. */
const appOf = (path: string): string | undefined => /^(.+?\.app)\/./i.exec(path)?.[1];

export class FirstOpen {
  readonly #platform: NodeJS.Platform;
  readonly #read: MarkReader;
  /** The marked programs that answered a start the person asked for: macOS has nothing left to ask about that very file, whatever its mark says. */
  readonly #answered = new Map<string, string>();

  constructor(o: { platform?: NodeJS.Platform; read?: MarkReader } = {}) {
    this.#platform = o.platform ?? process.platform;
    this.#read = o.read ?? readMark;
  }

  /** Whether macOS would ask about `program` now. Looked up afresh each time: a yes, or a new file in its place, counts at once. */
  async asks(program: string): Promise<boolean> {
    if (this.#platform !== "darwin") return false;
    const file = await realPathOf(program);
    if (SYSTEMS.test(file)) return false;
    if (!markAsks(await this.#read(file))) return false;
    const app = appOf(file);
    if (app !== undefined && !markAsks(await this.#read(app))) return false;
    const known = this.#answered.get(file);
    return known === undefined || known !== await stampOf(file);
  }

  /** `program` was started for the person and answered. */
  async answered(program: string): Promise<void> {
    if (this.#platform !== "darwin" || !(await this.asks(program))) return;
    const file = await realPathOf(program), stamp = await stampOf(file);
    if (stamp !== undefined) this.#answered.set(file, stamp);
  }
}

const stampOf = async (file: string): Promise<string | undefined> => {
  const st = await stat(file).catch(() => undefined);
  return st === undefined ? undefined : `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`;
};

/** The engine's own. */
export const firstOpen = new FirstOpen();

/** How long a start the person asked for waits for their answer to macOS's question. */
export const FIRST_OPEN_WAIT_MS = 120_000;

/** So long without a word, and a start whose program macOS may be asking about says what it waits for. */
export const FIRST_OPEN_SAY_MS = 2_000;

/** What a session says while its program waits for that answer, and where none came. */
export const askedByMacos = (program: string, computer: string): string => `macOS asks whether “${program}” may be opened. Answer it on ${computer}, and this goes on.`;
export const notAnsweredYet = (program: string, computer: string): string => `“${program}” wasn't started: macOS still asks about it before its first start. Open it once on ${computer}, then try again.`;

/** Why a program wasn't started in the background, for a log or the plugin that asked. The usage kit knows it by its first words (`runOutside`). */
export const notOpenedYet = (program: string): string => `macOS still asks about ${program} before its first start, so MOSS doesn't start it by itself`;
