// A long chat for both phones' harnesses (Android's is apps/android/engine/e2e/engine.ts): a bot of its own with `messages` said in its conversation, so
// that the app can be read back through them; and on a Mac, what the simulator's programs take while it is.

const LINES = [
  "A short one.",
  "This one goes over a line or two on a phone, as most of what a bot says does when it has something to tell.",
  "- the first of three\n- the second of three\n- the third, with a little more to it than the others",
  "Longer still: it says what was done, what was found on the way, and what is left to do after it, so that the row stands some lines high and the list has rows of many heights to lay out as it is read back.",
];
const ASKED = "Tell me all of it";

type Said = (session: string, m: { text: string }) => Promise<{ message: unknown } | { why: string }>;

/** A bot says something only while it has a turn, so the whole chat is said in one: the harness's driver hands each turn here first (`turn`). */
export class LongChatHarness {
  readonly #asked = new Map<string, { messages: number; said(): void; failed(e: Error): void }>();

  /** True: this turn was the one a long chat is said in. */
  async turn(input: { text?: string }, o: { session: string; say: Said }): Promise<boolean> {
    const asked = this.#asked.get(o.session);
    if (asked === undefined || !String(input.text ?? "").includes(ASKED)) return false;
    this.#asked.delete(o.session);
    for (let i = 1; i <= asked.messages; i++) {
      const r = await o.say(o.session, { text: `Message ${i}. ${LINES[i % LINES.length]}` });
      if ("why" in r) { asked.failed(new Error(`the long chat's message ${i} wasn't taken: ${r.why}`)); return true; }
    }
    asked.said();
    return true;
  }

  /** A new bot, and once this returns, `messages` of its own in its conversation. */
  async make(ok: <T>(method: string, params?: unknown) => Promise<T>, name: string, messages: number): Promise<{ id: string; mainSession: string }> {
    const { bot } = await ok<{ bot: { id: string; mainSession: string } }>("bot.create", { name });
    const said = new Promise<void>((done, failed) => this.#asked.set(bot.mainSession, { messages, said: done, failed }));
    await ok("session.send", { id: bot.mainSession, message: { text: ASKED, clientMessageId: `long-chat-${bot.id}` } });
    await said;
    return bot;
  }
}

export interface Program { name: "app" | "page" | "graphics"; pid: number; /** Seconds of processor it has used. */ cpu: number; /** What it takes of the memory, in MB. */ mb: number }
const NAMES: readonly [RegExp, Program["name"]][] = [[/\/MOSS\.app\/MOSS$/, "app"], [/com\.apple\.WebKit\.WebContent[^/]*$/, "page"], [/com\.apple\.WebKit\.GPU[^/]*$/, "graphics"]];
const run = async (cmd: string[]) => { const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" }); const text = await new Response(p.stdout).text(); await p.exited; return text; };

/** MOSS and the web view's programs in the simulator, which are programs of this Mac: their names and what they use, nothing else of them. */
export async function programs(): Promise<Program[]> {
  const found = (await run(["ps", "-axo", "pid=,time=,comm="])).split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(.*)$/.exec(line), name = NAMES.find(([is]) => is.test(m?.[5] ?? ""))?.[1];
    return m === null || name === undefined ? [] : [{ name, pid: Number(m[1]), cpu: Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]) }];
  });
  return Promise.all(found.map(async (p) => {
    const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(await run(["footprint", "-p", String(p.pid)]));
    return { ...p, mb: m === null ? 0 : Math.round(Number(m[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2] as "KB" | "MB" | "GB"]) };
  }));
}
