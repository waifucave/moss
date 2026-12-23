// scripts/with-private-secret-service.sh: it answers with the command's own exit code, whatever its cleanup meets, and its temp folder goes.
// The bus and the keyring are stand-ins, as is a `chmod` or `rm` that meets a file a process still ending has taken away.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "private-secret-service-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(name: string, command: string, stand: Record<string, string> = {}): { code: number; out: string; left: number } {
  const bin = join(root, name, "bin"), tmp = join(root, name, "tmp");
  mkdirSync(bin, { recursive: true });
  mkdirSync(tmp);
  const programs = { "dbus-run-session": 'shift\nexec "$@"', "gnome-keyring-daemon": "cat >/dev/null", ...stand };
  for (const [p, body] of Object.entries(programs)) { writeFileSync(join(bin, p), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, p), 0o755); }
  const r = Bun.spawnSync(["bash", join(import.meta.dir, "with-private-secret-service.sh"), "bash", "-c", command],
    { env: { PATH: `${bin}:${process.env.PATH ?? ""}`, TMPDIR: tmp }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode ?? -1, out: `${r.stdout.toString()}${r.stderr.toString()}`, left: readdirSync(tmp).length };
}
const GONE = 'if [ "$1" = -R ]; then /bin/chmod "$@"; echo "chmod: cannot access" >&2; exit 1; fi\nexec /bin/chmod "$@"';

test.skipIf(process.platform === "win32")("the command's exit code is the answer, a pass and a failure alike, and the folder is gone", () => {
  expect(run("pass", "true")).toMatchObject({ code: 0, left: 0 });
  expect(run("fail", "exit 7")).toMatchObject({ code: 7, left: 0 });
});

test.skipIf(process.platform === "win32")("a file taken away during the cleanup doesn't turn a pass into a failure, nor a failure into another code", () => {
  expect(run("gone-pass", "true", { chmod: GONE })).toMatchObject({ code: 0, left: 0 });
  expect(run("gone-fail", "exit 7", { chmod: GONE })).toMatchObject({ code: 7, left: 0 });
});

test.skipIf(process.platform === "win32")("a folder that can't be removed at once is tried again; one that stays is said, and the answer is still the command's", () => {
  const once = run("busy-once", "true", { rm: 'n="$(cat "$0.n" 2>/dev/null || echo 0)"; echo $((n + 1)) > "$0.n"\n[ "$n" -gt 0 ] || exit 1\nexec /bin/rm "$@"' });
  expect(once).toMatchObject({ code: 0, left: 0, out: "" });
  const stays = run("busy", "true", { rm: "exit 1" });
  expect(stays).toMatchObject({ code: 0, left: 1 });
  expect(stays.out).toContain("could not be removed");
});
