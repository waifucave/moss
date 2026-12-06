// The terminal panel's shell on a real Windows pseudo-console, through the engine's own terminals (`LocalTerminals`) and the
// real helper (moss-conpty, native/conpty), on a Windows runner: the tree job's Windows leg builds the helper and runs this
// with MOSS_CONPTY_BIN set and MOSS_CONPTY_REQUIRE_BINARY=1 (so a missing build fails, never skips). Every check types into
// the user's own shell (`userShell`: PowerShell 7 on the runner) and reads what comes back; a value the check looks for is
// built by the shell from pieces, so the typed line's echo never matches it.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalTerminals, PIPES_NOTE } from "../../src/tree/terminals";

const BIN = process.env.MOSS_CONPTY_BIN;
const REQUIRED = process.env.MOSS_CONPTY_REQUIRE_BINARY === "1";
const ON = process.platform === "win32" && (BIN !== undefined || REQUIRED);

/** The screen's text without escape sequences (OSC, CSI, charset and keypad modes). */
const plain = (s: string): string =>
  s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?<>=!]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[()][0-9A-Za-z]/g, "")
    .replace(/\u001b[=>78]/g, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One terminal, read as a person would: its output kept, the queries a terminal answers (cursor position, device
 *  attributes) answered as xterm.js would, its exit recorded. */
class Term {
  raw = "";
  exited: { code: number | null } | undefined;
  /** Whether any frame said the shell runs on pipes (the panel's one line). */
  pipes = false;
  readonly id: string;
  constructor(readonly t: LocalTerminals, size = { cols: 100, rows: 30 }) {
    this.id = t.open(tmpdir(), size, { device: null }, (o) => {
      this.raw += o.data;
      if (o.exited) this.exited = o.exited;
      if (o.pipes) this.pipes = true;
      if (/\u001b\[6n/.test(o.data)) void t.write(this.id, "\u001b[1;1R").catch(() => {});
      if (/\u001b\[0?c/.test(o.data)) void t.write(this.id, "\u001b[?1;0c").catch(() => {});
    });
  }
  mark(): number {
    return this.raw.length;
  }
  type(s: string): Promise<void> {
    return this.t.write(this.id, s);
  }
  async until(re: RegExp, from = 0, ms = 60_000): Promise<RegExpMatchArray> {
    const end = Date.now() + ms;
    for (;;) {
      const m = plain(this.raw.slice(from)).match(re);
      if (m) return m;
      if (Date.now() > end) throw new Error(`no ${re} within ${ms} ms; the screen said:\n${JSON.stringify(plain(this.raw.slice(from)).slice(-2000))}`);
      await sleep(100);
    }
  }
  async untilExit(ms = 30_000): Promise<{ code: number | null }> {
    const end = Date.now() + ms;
    while (!this.exited && Date.now() < end) await sleep(100);
    if (!this.exited) throw new Error("the terminal never reported its exit");
    return this.exited;
  }
  /** Waits for the prompt, types `line` and Enter, and waits for `re` in what follows. */
  async run(line: string, re: RegExp, ms?: number): Promise<RegExpMatchArray> {
    const from = this.mark();
    await this.type(`${line}\r`);
    return this.until(re, from, ms);
  }
  close(): void {
    this.t.close(this.id);
  }
}

const PROMPT = /PS [^\r\n>]*>/;

async function withShell<T>(fn: (term: Term, logged: string[]) => Promise<T>, opts: { conpty?: string | null; size?: { cols: number; rows: number } } = {}): Promise<T> {
  const logged: string[] = [];
  const t = new LocalTerminals({ conpty: opts.conpty === undefined ? BIN! : opts.conpty, log: (l) => logged.push(l) });
  const term = new Term(t, opts.size);
  try {
    await term.until(PROMPT, 0, 60_000);
    return await fn(term, logged);
  } finally {
    t.closeAll();
  }
}

/** Whether a process with this id is running, by its id alone (tasklist's filter). */
function alive(pid: number): boolean {
  const r = Bun.spawnSync(["tasklist", "/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"], { stdout: "pipe", stderr: "ignore" });
  return new TextDecoder().decode(r.stdout).includes(`"${pid}"`);
}

describe.skipIf(!ON)("the terminal on a Windows pseudo-console (moss-conpty)", () => {
  test("the helper is built", () => {
    expect(BIN, "MOSS_CONPTY_BIN").toBeDefined();
    expect(existsSync(BIN!), BIN).toBe(true);
  });

  test("a program sees a console: not redirected, isatty true, code page 65001, and no note about pipes", async () => {
    await withShell(async (term, logged) => {
      const r = await term.run("'REDIR=' + [Console]::IsOutputRedirected + ',' + [Console]::IsInputRedirected", /REDIR=(\w+),(\w+)/);
      console.log(`conpty: ${r[0]}`);
      expect([r[1], r[2]]).toEqual(["False", "False"]);
      expect(term.pipes).toBe(false);
      const tty = await term.run(`& '${process.execPath}' -e "console.log('TT' + 'Y=' + process.stdout.isTTY + ',' + process.stdin.isTTY)"`, /TTY=(\w+),(\w+)/);
      console.log(`conpty: ${tty[0]}`);
      expect([tty[1], tty[2]]).toEqual(["true", "true"]);
      const cp = await term.run("chcp", /Active code page: (\d+)/);
      console.log(`conpty: ${cp[0]}`);
      expect(cp[1]).toBe("65001");
      expect(logged).toEqual([]);
    });
  }, 120_000);

  test("colours arrive as VT sequences", async () => {
    await withShell(async (term) => {
      const from = term.mark();
      await term.run("Write-Host -ForegroundColor Red ('CO' + 'LOR')", /COLOR/);
      const raw = term.raw.slice(from);
      const m = raw.match(/\u001b\[(?:[0-9;]*;)?(31|91|38;5;9|38;2;\d+;\d+;\d+)(?:;[0-9;]*)?m(?:\u001b\[[0-9;?]*[A-Za-z])*COLOR/);
      console.log(`conpty: colour ${JSON.stringify(m?.[0])}`);
      expect(m).not.toBeNull();
    });
  }, 120_000);

  test("the window size is the one sent, and follows a resize", async () => {
    await withShell(async (term) => {
      const size = "'SI' + 'ZE=' + [Console]::WindowWidth + 'x' + [Console]::WindowHeight";
      const a = await term.run(size, /SIZE=(\d+x\d+)/);
      expect(a[1]).toBe("100x30");
      term.t.resize(term.id, 120, 40);
      await sleep(500);
      const b = await term.run(size, /SIZE=(\d+x\d+)/);
      console.log(`conpty: ${a[0]} then ${b[0]}`);
      expect(b[1]).toBe("120x40");
    }, { size: { cols: 100, rows: 30 } });
  }, 120_000);

  test("Ctrl-C interrupts ping -t and the shell survives", async () => {
    await withShell(async (term) => {
      const from = term.mark();
      await term.type("ping -t 127.0.0.1\r");
      const end = Date.now() + 60_000;
      while ((plain(term.raw.slice(from)).match(/Reply from 127\.0\.0\.1/g) ?? []).length < 2) {
        if (Date.now() > end) throw new Error(`ping never replied twice:\n${JSON.stringify(plain(term.raw.slice(from)).slice(-1500))}`);
        await sleep(100);
      }
      const at = term.mark();
      await term.type("\u0003");
      const c = await term.until(/Control-C/, at, 30_000);
      await term.until(PROMPT, at, 30_000);
      const alive = await term.run("'ALI' + 'VE'", /ALIVE/);
      console.log(`conpty: ${c[0]} interrupted ping; the shell said ${alive[0]}`);
      expect(term.exited).toBeUndefined();
    });
  }, 120_000);

  test("typed non-ASCII text round-trips through the shell", async () => {
    await withShell(async (term) => {
      const r = await term.run("$s = 'Grüße-日本'; 'RT=' + $s + '|' + [int][char]'日' + '|' + [int][char]'ü'", /RT=([^|\r\n]*)\|(\d+)\|(\d+)/);
      console.log(`conpty: ${r[0]}`);
      expect([r[1], r[2], r[3]]).toEqual(["Grüße-日本", "26085", "252"]);
    });
  }, 120_000);

  test("the shell's exit code is reported", async () => {
    await withShell(async (term) => {
      await term.type("exit 7\r");
      const e = await term.untilExit();
      console.log(`conpty: the shell exited with ${e.code}`);
      expect(e.code).toBe(7);
    });
  }, 120_000);

  test("closing the terminal ends the shell's whole process tree (by pid)", async () => {
    await withShell(async (term) => {
      const r = await term.run("$p = Start-Process -FilePath ping.exe -ArgumentList '-t','127.0.0.1' -NoNewWindow -PassThru; 'PI' + 'DS=' + $PID + ',' + $p.Id", /PIDS=(\d+),(\d+)/);
      const [shell, child] = [Number(r[1]), Number(r[2])];
      // The probe's positive control: both are running before the close.
      expect([alive(shell), alive(child)]).toEqual([true, true]);
      term.close();
      await term.untilExit();
      const end = Date.now() + 15_000;
      while ((alive(shell) || alive(child)) && Date.now() < end) await sleep(200);
      console.log(`conpty: after the close, shell ${shell} running=${alive(shell)}, its ping ${child} running=${alive(child)}`);
      expect([alive(shell), alive(child)]).toEqual([false, false]);
    });
  }, 120_000);

  test("without the helper, the shell runs on pipes, and the engine log says so once", async () => {
    const logged: string[] = [];
    const t = new LocalTerminals({ conpty: join(tmpdir(), "no-such-folder", "moss-conpty.exe"), log: (l) => logged.push(l) });
    try {
      for (let i = 0; i < 2; i++) {
        const term = new Term(t);
        const r = await term.run("'RE' + 'DIR=' + [Console]::IsOutputRedirected", /REDIR=(\w+)/);
        expect(r[1]).toBe("True");
        // The panel is told, for its one line.
        expect(term.pipes).toBe(true);
        term.close();
      }
      console.log(`conpty: fallback said ${JSON.stringify(logged)}`);
      expect(logged.length).toBe(1);
      expect(logged[0]!.startsWith(PIPES_NOTE)).toBe(true);
    } finally {
      t.closeAll();
    }
  }, 120_000);

  test("a helper that can't start the shell (not moss-conpty at all) falls back to pipes", async () => {
    const logged: string[] = [];
    const notIt = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");
    const t = new LocalTerminals({ conpty: notIt, log: (l) => logged.push(l) });
    try {
      const term = new Term(t);
      const r = await term.run("'RE' + 'DIR=' + [Console]::IsOutputRedirected", /REDIR=(\w+)/);
      expect(r[1]).toBe("True");
      expect(term.pipes).toBe(true);
      console.log(`conpty: a broken helper said ${JSON.stringify(logged)}`);
      expect(logged.length).toBe(1);
      expect(logged[0]).toContain("moss-conpty");
    } finally {
      t.closeAll();
    }
  }, 120_000);
});
