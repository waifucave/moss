// What is typed while a page takes another's place arrives, whole and in order (the SDK's hand-over.ts, src/core/keyboard.ts), in a real Electron that is never on
// screen: where the browser sends a key while the focus moves between two pages is the browser's own doing, which no stand-in has. Most is put in as text, as the
// emoji panel and dictation do, with keys, Backspace and letters put together among it (one cut from its accent just then, the limit named in hand-over.ts, is counted and said, never red); the new page takes longer to draw its box than one letter follows the other.
// When the new page took the focus itself, nine rounds in ten lost something so. Run by ui-smoke.test.ts, where the tests with a real Electron run.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROUNDS = 10;

export function typedSwap(electron: () => string): void {
  const run = async (focusDuringEdit: boolean) => {
    const dir = mkdtempSync(join(tmpdir(), "moss-typed-"));
    try {
      const js = async (name: string) => (await (await Bun.build({ entrypoints: [join(import.meta.dir, "typed-swap", name)], target: "browser", ...{ macros: false } })).outputs[0]!.text()).replaceAll("</script", "<\\/script");
      const input = join(dir, "in.json"), out = join(dir, "out.json");
      writeFileSync(input, JSON.stringify({ focusDuringEdit, rounds: focusDuringEdit ? 0 : ROUNDS, root: await js("root.ts"), page: await js("page.ts") }));
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_TYPED_IN: input, MOSS_TYPED_OUT: out };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(electron(), [`--user-data-dir=${join(dir, "user-data")}`, "--site-per-process", join(import.meta.dir, "typed-swap", "main.mjs")], { env, encoding: "utf8", timeout: focusDuringEdit ? 20_000 : 200_000, killSignal: "SIGKILL" });
      expect(existsSync(out), `status ${String(r.status)}, signal ${String(r.signal)}\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2_000)}`).toBe(true);
      return JSON.parse(readFileSync(out, "utf8")) as { edit?: unknown; rounds: { typed: string; got: string }[] };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("the new box asks for focus during the old box's last edit: the 3 lands in the old box, the 4 in the new one", async () => {
    const { edit, rounds } = await run(true);
    const got = "🙂é01234";
    expect(edit, JSON.stringify(rounds)).toEqual({ before: "🙂é012", after: "🙂é0123", got, start: got.length, end: got.length });
  }, 30_000);

  test("typed while one page takes another's place: all of it arrives, in order", async () => {
    const { rounds } = await run(false);
    expect(rounds).toHaveLength(ROUNDS);
    for (const { typed } of rounds) expect(typed.length).toBeGreaterThan(20);
    const accents = rounds.reduce((n, x) => n + x.typed.split("é").length - 1, 0), cut = rounds.reduce((n, x) => n + x.got.split("´é").length - 1, 0);
    console.log(`accents through the change: ${accents - cut} of ${accents} whole`);
    expect(rounds.filter((x) => x.got.replaceAll("´é", "é") !== x.typed)).toEqual([]);
  }, 240_000);
}
