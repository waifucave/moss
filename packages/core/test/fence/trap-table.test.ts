// The supervisor's trap tables (`TRAPS_X64`, `TRAPS_ARM64`, and the socket traps) are syscall NUMBERS typed by hand, one comment each naming the call. A wrong number is silent: the
// call it names is never trapped (x86-64's rename was 38, which is setitimer there; arm64's renameat2 was 382, 32-bit ARM's number). So every (name, number) pair is checked
// here three ways: against a literal table written from the kernel's own (x86-64: arch/x86/entry/syscalls/syscall_64.tbl; arm64: include/uapi/asm-generic/unistd.h, v6.x), against the
// name the entry's own comment gives, and, wherever the runner has the kernel's headers, against the header's `__NR_<name>`. And live: the rename(2) call and setitimer behave.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import * as supervisor from "../../src/fence/linux-supervisor";
import type { Fence } from "../../src/contracts/fence";
import type { FencedRunResult } from "../../src/fence/spawn";

/** The kernel's numbers, by call name. */
const KERNEL = {
  x64: { open: 2, creat: 85, mkdir: 83, mknod: 133, rename: 82, link: 86, symlink: 88, openat: 257, mkdirat: 258, mknodat: 259, renameat: 264, linkat: 265, symlinkat: 266, renameat2: 316, openat2: 437, connect: 42, bind: 49 },
  arm64: { openat: 56, openat2: 437, mkdirat: 34, mknodat: 33, renameat2: 276, renameat: 38, linkat: 37, symlinkat: 36, connect: 203, bind: 200 },
} as const;

const source = readFileSync(join(import.meta.dir, "../../src/fence/linux-supervisor.ts"), "utf8");
/** The entries of one table as the source states them: [number, the call its comment names]. */
function entries(table: string): [number, string][] {
  const start = source.indexOf(`const ${table}`);
  if (start < 0) return []; // the socket traps exist only where Unix sockets of a command's own do
  const body = source.slice(start, source.indexOf("];", start));
  return [...body.matchAll(/\{ nr: (\d+),[^\n]*\}, \/\/ ([a-z0-9_]+)/g)].map((m) => [Number(m[1]), m[2]!]);
}

/** A kernel header's `__NR_<name>` numbers, or null where the runner has none. */
function header(paths: readonly string[]): { path: string; nr: Map<string, number> } | null {
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const nr = new Map<string, number>();
    for (const m of readFileSync(path, "utf8").matchAll(/^#\s*define\s+__NR_(\w+)\s+(\d+)\s*$/gm)) nr.set(m[1]!, Number(m[2]));
    return { path, nr };
  }
  return null;
}

describe("the trap tables name the kernel's own numbers", () => {
  for (const [arch, tables, sockets] of [["x64", "TRAPS_X64", "SOCKET_TRAPS_X64"], ["arm64", "TRAPS_ARM64", "SOCKET_TRAPS_ARM64"]] as const) {
    test(`${arch}: every entry's comment names the call its number is, and the tables the code uses are those entries`, () => {
      const kernel: Record<string, number> = KERNEL[arch];
      const all = [...entries(tables), ...entries(sockets)];
      expect(entries(tables).length).toBeGreaterThan(5);
      const wrong = all.filter(([nr, name]) => kernel[name] !== nr).map(([nr, name]) => `${name}: ${nr}, the kernel's is ${kernel[name] ?? "(not a call this table knows)"}`);
      expect(wrong).toEqual([]);
      // The tables in use are exactly the source's entries (nothing built or edited elsewhere).
      const sockTable = (supervisor as { socketTrapTable?: (a: string) => readonly { nr: number }[] | null }).socketTrapTable;
      expect([...(supervisor.trapTable(arch)!), ...((sockTable?.(arch)) ?? [])].map((t) => t.nr)).toEqual(all.map(([nr]) => nr));
      console.log(`trap table ${arch}: ${all.map(([nr, name]) => `${name}=${nr}`).join(" ")}`);
    });
  }

  test("the literal tables agree with the kernel's headers, where the runner has them", () => {
    const sources = [
      ["x64", header(["/usr/include/asm/unistd_64.h", "/usr/include/x86_64-linux-gnu/asm/unistd_64.h"])],
      ["arm64", header(["/usr/include/asm-generic/unistd.h", "/usr/include/aarch64-linux-gnu/asm/unistd.h"])],
    ] as const;
    let checked = 0;
    for (const [arch, h] of sources) {
      console.log(`kernel header for ${arch}: ${h === null ? "none on this runner" : h.path}`);
      if (h === null) continue;
      const kernel: Record<string, number> = KERNEL[arch];
      const wrong = Object.entries(kernel).filter(([name, nr]) => h.nr.has(name) && h.nr.get(name) !== nr).map(([name, nr]) => `${name}: ours ${nr}, header ${h.nr.get(name)}`);
      expect(wrong).toEqual([]);
      checked += Object.keys(kernel).filter((name) => h.nr.has(name)).length;
    }
    console.log(`kernel header pairs checked: ${checked}`);
  });
});

const linuxBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") && Bun.spawnSync(["python3", "-c", "1"]).exitCode === 0;
const roots: string[] = [];
afterAll(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });
const text = (r: FencedRunResult): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : r.kind === "refused" ? `refused: ${r.reason}` : "timed out").replace(/\s+/g, " ").trim();

describe.skipIf(!linuxBwrap)("on the real sandbox: rename(2) is supervised, and setitimer is no rename", () => {
  function world() {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-trap-")));
    roots.push(home);
    for (const d of ["work/proj", "tmp", ".moss"]) mkdirSync(join(home, d), { recursive: true });
    const held = join(home, "work", "proj", ".envrc"); // a held name that is not there: a file that runs when the person enters the folder
    const base = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(home, "tmp") });
    const fence = new Proxy(base, {
      get(t, k) {
        if (k === "policy") return (ctx?: Parameters<Fence["policy"]>[0]) => { const p = t.policy(ctx); return { ...p, allowWrite: [join(home, "work")], denyWrite: [...p.denyWrite, held] }; };
        const v = Reflect.get(t, k, t) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    }) as MossFence;
    const spawner = fencedSpawner({ fence, sandboxMode: "names" });
    const py = (body: string) => `python3 - <<'MOSS_PY'\nimport os,errno,signal,time\ntry:\n${body.split("\n").map((l) => `    ${l}`).join("\n")}\n    print('OK')\nexcept OSError as e:\n    print('ERR', errno.errorcode.get(e.errno, e.errno))\nMOSS_PY`;
    const run = (command: string) => spawner.run({ command, cwd: join(home, "work", "proj"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 60_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
    return { home, held, run, py, available: spawner.available };
  }

  test("os.rename (the rename(2) call itself) of a written file onto a held name that is not there is refused, and a rename elsewhere in the folder works", async () => {
    const w = world();
    if (!w.available) return;
    const write = `open('staged','w').write('x')\n`;
    expect(text(await w.run(w.py(`${write}os.rename('staged','plain.txt')`)))).toBe("OK"); // the script itself works
    expect(existsSync(join(w.home, "work", "proj", "plain.txt"))).toBe(true);
    expect(text(await w.run(w.py(`${write}os.rename('staged','${w.held}')`)))).toMatch(/^ERR (EACCES|EPERM|EROFS)$/);
    expect(existsSync(w.held)).toBe(false);
    expect(text(await w.run(`echo x > '${w.held}'; echo $?`))).not.toMatch(/^0\b/); // the plain write is refused the same way
    expect(text(await w.run(w.py(`${write}os.link('staged','${w.held}')`)))).toMatch(/^ERR (EACCES|EPERM|EROFS)$/);
    expect(existsSync(w.held)).toBe(false);
  }, 120_000);

  test("a command that sets an interval timer runs normally (setitimer was trapped as if it were rename)", async () => {
    const w = world();
    if (!w.available) return;
    const out = text(await w.run(w.py(`got=[]\nsignal.signal(signal.SIGALRM, lambda *a: got.append(1))\nsignal.setitimer(signal.ITIMER_REAL, 0.02)\ntime.sleep(0.2)\nassert got, 'no tick'`)));
    expect(out).toBe("OK");
  }, 120_000);
});
