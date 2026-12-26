// What is typed while a page takes another's place arrives, whole and in order (the SDK's hand-over.ts, src/core/keyboard.ts), in a real Electron that is never on
// screen: where the browser sends a key while the focus moves between two pages is the browser's own doing, which no stand-in has. Most is put in as text, as the
// emoji panel and dictation do, with keys and Backspace among it (an accent begun in the very moment the keyboard moves is cut by the browser: not typed here); the new page takes longer to draw its box than one letter follows the other.
// When the new page took the focus itself, nine rounds in ten lost something so. Run by ui-smoke.test.ts, where the tests with a real Electron run.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROUNDS = 10;

export function typedSwap(electron: () => string): void {
  test("typed while one page takes another's place: all of it arrives, in order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-typed-"));
    try {
      const js = async (name: string) => (await (await Bun.build({ entrypoints: [join(import.meta.dir, "typed-swap", name)], target: "browser", ...{ macros: false } })).outputs[0]!.text()).replaceAll("</script", "<\\/script");
      const input = join(dir, "in.json"), out = join(dir, "out.json");
      writeFileSync(input, JSON.stringify({ rounds: ROUNDS, root: await js("root.ts"), page: await js("page.ts") }));
      const env: NodeJS.ProcessEnv = { ...process.env, MOSS_TYPED_IN: input, MOSS_TYPED_OUT: out };
      delete env.ELECTRON_RUN_AS_NODE;
      const r = spawnSync(electron(), [`--user-data-dir=${join(dir, "user-data")}`, "--site-per-process", join(import.meta.dir, "typed-swap", "main.mjs")], { env, encoding: "utf8", timeout: 200_000, killSignal: "SIGKILL" });
      expect(existsSync(out), `status ${String(r.status)}, signal ${String(r.signal)}\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2_000)}`).toBe(true);
      const rounds = JSON.parse(readFileSync(out, "utf8")) as { typed: string; got: string }[];
      expect(rounds).toHaveLength(ROUNDS);
      for (const { typed } of rounds) expect(typed.length).toBeGreaterThan(20);
      expect(rounds.filter((x) => x.got !== x.typed)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
}
