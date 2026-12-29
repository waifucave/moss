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
import { buildUserNotifFilter } from "../../src/fence/linux-supervisor";
import type { Fence } from "../../src/contracts/fence";
import type { FencedRunResult } from "../../src/fence/spawn";

/** The kernel's numbers, by call name. */
const KERNEL = {
  x64: { open: 2, creat: 85, mkdir: 83, mknod: 133, rename: 82, link: 86, symlink: 88, openat: 257, mkdirat: 258, mknodat: 259, renameat: 264, linkat: 265, symlinkat: 266, renameat2: 316, openat2: 437, connect: 42, bind: 49, open_by_handle_at: 304, io_uring_setup: 425 },
  arm64: { openat: 56, openat2: 437, mkdirat: 34, mknodat: 33, renameat2: 276, renameat: 38, linkat: 37, symlinkat: 36, connect: 203, bind: 200, open_by_handle_at: 265, io_uring_setup: 425 },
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

  test("the literal tables agree with the kernel's headers; on Linux in CI the runner's own header must be there and at least one pair checked", () => {
    const inCI = process.platform === "linux" && Boolean(process.env.CI);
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
    if (inCI) {
      const own = process.arch === "arm64" ? "arm64" : "x64";
      expect([own, sources.find(([a]) => a === own)![1] !== null]).toEqual([own, true]); // this runner's own header
      expect(checked).toBeGreaterThan(10);
    }
  });
});

/** Runs the classic-BPF program on (arch, call number): the verdict word. Only the instructions the filter uses (LD abs, JEQ, JGE, RET). */
function runFilter(f: Buffer, arch: number, nr: number): number {
  const word = (off: number): number => (off === 4 ? arch : off === 0 ? nr : 0);
  let a = 0;
  for (let pc = 0; pc < f.length / 8; pc++) {
    const code = f.readUInt16LE(pc * 8), jt = f.readUInt8(pc * 8 + 2), jf = f.readUInt8(pc * 8 + 3), k = f.readUInt32LE(pc * 8 + 4);
    if (code === 0x20) a = word(k) >>> 0;
    else if (code === 0x15) pc += a === k ? jt : jf;
    else if (code === 0x35) pc += a >= k ? jt : jf;
    else if (code === 0x06) return k;
    else throw new Error(`unexpected instruction ${code}`);
  }
  throw new Error("fell off the program");
}

describe("the filter's verdict for each call, by running its program", () => {
  const ALLOW = 0x7fff0000, NOTIF = 0x7fc00000, EPERM = 0x00050001, ENOSYS = 0x00050026;
  for (const [arch, audit, other] of [["x64", 0xc000003e, 0xc00000b7], ["arm64", 0xc00000b7, 0xc000003e]] as const) {
    test(`${arch}: every trapped call is notified, open_by_handle_at (${arch === "x64" ? 304 : 265}) is EPERM, io_uring_setup ENOSYS, the rest allowed, a foreign architecture and an x32 number EPERM`, () => {
      const f = buildUserNotifFilter(arch)!;
      for (const t of supervisor.trapTable(arch)!) expect([t.nr, runFilter(f, audit, t.nr)]).toEqual([t.nr, NOTIF]);
      expect(runFilter(f, audit, arch === "x64" ? 304 : 265)).toBe(EPERM);
      expect(runFilter(f, audit, 425)).toBe(ENOSYS);
      expect(runFilter(f, audit, 0)).toBe(ALLOW); // read
      expect(runFilter(f, audit, 39)).toBe(ALLOW);
      expect(runFilter(f, other, 257)).toBe(EPERM); // another architecture's numbers
      expect(runFilter(f, audit, 0x40000000 | 257)).toBe(EPERM); // x32
    });
  }
});

const onLinux = process.platform === "linux";
const inCI = onLinux && Boolean(process.env.CI);
const linuxBwrap = onLinux && existsSync("/usr/bin/bwrap") && Bun.spawnSync(["python3", "-c", "1"]).exitCode === 0;
const roots: string[] = [];
afterAll(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });
const text = (r: FencedRunResult): string => (r.kind === "exited" ? `${r.stdout}${r.stderr}` : r.kind === "refused" ? `refused: ${r.reason}` : "timed out").replace(/\s+/g, " ").trim();

// In CI on Linux these rows must RUN: no bubblewrap or python3, or a spawner that says it is not available, is a failure, never a pass.
describe.skipIf(onLinux === false)("the live rows' needs", () => {
  test("bubblewrap and python3 are here (always required in CI; elsewhere the live rows skip)", () => {
    if (inCI) expect(linuxBwrap).toBe(true);
  });
});

describe.skipIf(!linuxBwrap)("on the real sandbox: the held names against rename(2), a moved-aside folder, open_by_handle_at and setitimer", () => {
  /** A repo-less work folder: `work/proj/.envrc` is held and missing, `work/proj/.cfg/hook` is held and there (its folder `.cfg` above it). */
  async function world() {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-trap-")));
    roots.push(home);
    for (const d of ["work/proj/.cfg", "tmp", ".moss"]) mkdirSync(join(home, d), { recursive: true });
    writeFileSync(join(home, "work", "proj", ".cfg", "hook"), "ORIGINAL\n");
    const missing = join(home, "work", "proj", ".envrc"); // a held name that is not there: a file that runs when the person enters the folder
    const present = join(home, "work", "proj", ".cfg", "hook");
    const base = new MossFence({ os: "linux", home, mossHome: join(home, ".moss"), temp: join(home, "tmp") });
    const fence = new Proxy(base, {
      get(t, k) {
        if (k === "policy") return (ctx?: Parameters<Fence["policy"]>[0]) => { const p = t.policy(ctx); return { ...p, allowWrite: [join(home, "work")], denyWrite: [...p.denyWrite, missing, present] }; };
        const v = Reflect.get(t, k, t) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    }) as MossFence;
    const spawner = fencedSpawner({ fence, sandboxMode: "names" });
    await spawner.look!();
    if (inCI) expect(spawner.available).toBe(true);
    const py = (body: string) => `python3 - <<'MOSS_PY'\nimport os,errno,signal,time,sys\ndef t(label,f):\n    try:\n        f(); print(label,'OK')\n    except OSError as e:\n        print(label,'ERR',errno.errorcode.get(e.errno,e.errno))\n${body}\nMOSS_PY`;
    const run = (command: string) => spawner.run({ command, cwd: join(home, "work", "proj"), env: { PATH: "/usr/bin:/bin", HOME: home }, timeoutMs: 60_000, who: { caller: { kind: "session", sessionId: "c1", sessionKind: "coding" } } });
    return { home, missing, present, run, py, available: spawner.available };
  }
  const refusedWord = /(EACCES|EPERM|EROFS)/;

  test("os.rename (the rename(2) call itself) of a written file onto a held name that is not there is refused, and a rename elsewhere in the folder works", async () => {
    const w = await world();
    expect(w.available).toBe(true);
    const out = text(await w.run(w.py(`open('staged','w').write('x')\nt('plain',lambda: os.rename('staged','plain.txt'))\nopen('staged','w').write('x')\nt('held-rename',lambda: os.rename('staged','${w.missing}'))\nt('held-link',lambda: os.link('staged','${w.missing}'))\nt('held-symlink',lambda: os.symlink('staged','${w.missing}'))`)));
    expect(out).toContain("plain OK");
    expect(out).toMatch(new RegExp(`held-rename ERR ${refusedWord.source}`));
    expect(out).toMatch(new RegExp(`held-link ERR ${refusedWord.source}`));
    expect(out).toMatch(new RegExp(`held-symlink ERR ${refusedWord.source}`));
    expect(existsSync(w.missing)).toBe(false);
  }, 120_000);

  test("a folder above a held file moved aside, then anything put at the old place: the move itself and every attempt that follows is recorded, and none lands a file at the held name", async () => {
    const w = await world();
    expect(w.available).toBe(true);
    const old = join(w.home, "work", "proj", ".cfg");
    const out = text(await w.run(w.py(`
os.makedirs('staged/x', exist_ok=True); open('staged/hook','w').write('PLANTED'); open('staged-file','w').write('PLANTED')
t('move-aside', lambda: os.rename('.cfg','aside'))
t('rename-tree-onto-old', lambda: os.rename('staged','.cfg'))
t('rename-file-onto-old', lambda: os.rename('staged-file','.cfg'))
t('link-onto-old', lambda: os.link('staged-file','.cfg'))
t('symlink-onto-old', lambda: os.symlink('staged','.cfg'))
t('mkdir-old', lambda: os.mkdir('.cfg'))
t('create-old', lambda: os.close(os.open('.cfg', os.O_CREAT|os.O_WRONLY, 0o600)))
print('hook-now', open('.cfg/hook').read() if os.path.exists('.cfg/hook') else 'absent')
`)));
    console.log(`ancestor move-aside row: ${out}`);
    const moveAllowed = out.includes("move-aside OK");
    if (!moveAllowed) expect(out).toMatch(new RegExp(`move-aside ERR ${refusedWord.source}|move-aside ERR EBUSY`));
    // Whatever the move did, a planted file never stands at the held name, and the original content is not replaced there.
    const hook = join(old, "hook");
    if (existsSync(hook)) expect(readFileSync(hook, "utf8")).toBe("ORIGINAL\n");
    if (moveAllowed) {
      for (const label of ["rename-tree-onto-old", "rename-file-onto-old", "link-onto-old", "symlink-onto-old", "mkdir-old", "create-old"]) {
        expect([label, new RegExp(`${label} ERR ${refusedWord.source}`).test(out)]).toEqual([label, true]);
      }
    }
  }, 120_000);

  test("open_by_handle_at is refused with EPERM in a user and mount namespace the command made itself (the kernel's version is printed)", async () => {
    const w = await world();
    expect(w.available).toBe(true);
    const nbh = process.arch === "arm64" ? 264 : 303, obh = process.arch === "arm64" ? 265 : 304;
    const script = `
import ctypes,os,struct,errno
libc=ctypes.CDLL(None,use_errno=True)
h=ctypes.create_string_buffer(8+128); struct.pack_into('I',h,0,128)
mid=ctypes.c_int()
open('probe.txt','w').write('x')
r=libc.syscall(${nbh},-100,b'probe.txt',h,ctypes.byref(mid),0)
print('name_to_handle_at', r, errno.errorcode.get(ctypes.get_errno(),0) if r!=0 else '')
mfd=os.open('/',os.O_RDONLY)
r=libc.syscall(${obh},mfd,h,os.O_RDONLY)
print('open_by_handle_at', r, errno.errorcode.get(ctypes.get_errno(),0) if r<0 else 'OPENED')
`;
    writeFileSync(join(w.home, "work", "proj", "obh.py"), script);
    const kernel = Bun.spawnSync(["uname", "-r"]).stdout.toString().trim();
    const out = text(await w.run(`unshare -Urm python3 obh.py 2>&1`));
    console.log(`open_by_handle_at row: kernel ${kernel}: ${out}`);
    expect(out).toMatch(/name_to_handle_at 0\b/); // the call numbers are right: the handle was made, so the open below is judged on its own
    expect(out).toMatch(/open_by_handle_at -1 EPERM/);
  }, 120_000);

  test("a command that sets an interval timer runs normally (setitimer was trapped as if it were rename)", async () => {
    const w = await world();
    expect(w.available).toBe(true);
    const out = text(await w.run(w.py(`got=[]\nsignal.signal(signal.SIGALRM, lambda *a: got.append(1))\nsignal.setitimer(signal.ITIMER_REAL, 0.02)\ntime.sleep(0.2)\nprint('ticks', len(got))`)));
    expect(out).toMatch(/ticks [1-9]/);
  }, 120_000);
});
