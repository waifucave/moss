// The decision table of a bot's file-tool permission check: for every row, what the check answers (allowed with no card,
// allowed after the reviewer, a card, or refused) and its exact words. Each row runs the real check as the engine wires it
// (`botApprovalCheck` with `fileToolCheckOptions`, its run-later places drawn from the session's real sandbox settings
// `botSandboxSettings` over the real fence's policy, `shellRoots` from the same draw, and the real broker with the on-disk
// path classes and held folders), over a home on this disk with git repositories, a hooks folder a config names, PATH
// folders, secret places, held links, hard links and links into fenced places, the bot's own folders and other bots'.
// Two homes: the MOSS home inside the user's home, and the MOSS home inside the temp folder beside hundreds of others.
// Every level. Then the functions the check is drawn from, for all three systems' path forms (drive letters, shares,
// short names, letter case, Unicode forms, `..`): whether a deny covers a path, the run-later names, the PATH folders,
// and the drawn settings themselves.
//
// The table holds what the check answers; a change that only makes the check faster leaves every row as it is.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck, fileToolCheckOptions, runsLaterPlace } from "../../src/approvals/bot-check";
import { heldFolderOfAny, pathFolders, pathsClassOnDisk } from "../../src/approvals/ordinary-paths";
import type { BotSessionContext } from "../../src/bots/service";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { opensAt } from "../../src/fence/open-level";
import { botSandboxSettings, denyRegex, rootCovered, runLaterByName } from "../../src/fence/sandbox-settings";
import { pathKey } from "../../src/fence/fold";
import { onDarwin } from "../helpers/darwin-only";

setDefaultTimeout(600_000);
// Each row group gets its own limit: CI passes a short default, and the crowded temp folder is slow to draw.
const slow = (name: string, fn: () => unknown) => test(name, fn as () => Promise<void>, 900_000);
const host: Os = onDarwin ? "macos" : "linux";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const h8 = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 8);
const LEVELS: Level[] = ["read-only", "ask", "ask-risky", "accept-edits", "automatic"];

/** What a refusal says, by its words (the hash pins them exactly; the label only makes the table readable). */
function label(message: string): string {
  if (message.includes("run or apply later")) return "run-later";
  if (message.includes("fenced on this environment")) return "fenced";
  if (message.includes("level doesn't allow")) return "level";
  if (message.includes("which bots never read or change")) return "secret";
  if (message.includes("the person declined it")) return "declined";
  if (message.includes("on your PATH") || message.includes("nobody can answer")) return "held";
  if (message.includes("doesn't let MOSS into")) return "unreachable";
  return "other";
}

interface World {
  name: string;
  base: string;
  level: Level;
  grants: string[];
  P: Record<string, string>;
  ctx: BotSessionContext;
  call(tool: string, input: Record<string, unknown>): Promise<string>;
  draw(): ReturnType<typeof botSandboxSettings>;
  throwingDraw: boolean;
  /** The levels that open this system (`fence/open-level.ts`) do; without it the session is held to its drawn settings at each, as where no level opens. */
  open?: boolean;
}

/** A home on this disk. `mossUnderTemp`: the MOSS home inside the temp folder, beside `siblings` other folders. */
function world(name: string, o: { mossUnderTemp: boolean; siblings: number }): World {
  const base = realpathSync(mkdtempSync(join(tmpdir(), `l4p-${name}-`)));
  temps.push(base);
  const user = join(base, "u");
  const temp = join(base, "t");
  const moss = o.mossUnderTemp ? join(temp, "moss-home") : join(user, ".moss");
  const scratch = join(moss, "scratch", "luna");
  const botRoot = join(moss, "bots", "luna");
  const P: Record<string, string> = {
    docs: join(user, "Documents", "notes.md"),
    docsNew: join(user, "Documents", "new.md"),
    docsNfd: join(user, "Documents", "cafe\u0301.md"),
    docsUp: join(user, "Documents", "..", "Projects", "app", ".git", "config"),
    src: join(user, "Projects", "app", "src", "a.ts"),
    gitConfig: join(user, "Projects", "app", ".git", "config"),
    gitUpper: join(user, "Projects", "app", ".GIT", "config"),
    hooksNamed: join(user, "Projects", "app", "hooks-x", "pre-commit"),
    vscodeCase: join(user, "Projects", "app", ".VsCode", "settings.json"),
    appBundle: join(user, "Projects", "MyApp.app", "Contents", "Info.plist"),
    linkedGit: join(user, "Projects", "linked-git", "config"),
    gitDirByContent: join(user, "Projects", "bare-repo", "config"),
    dotConfig: join(user, ".config", "tool", "c.toml"),
    homeFile: join(user, "top.txt"),
    zshrc: join(user, ".zshrc"),
    zshrcTarget: join(user, "dotfiles", "zshrc"),
    toolsBin: join(user, "tools", "bin", "run.sh"),
    localBin: join(user, ".local", "bin", "x"),
    ssh: join(user, ".ssh", "id_ed25519"),
    aws: join(user, ".aws", "credentials"),
    library: join(user, "Library", "Application Support", "Other", "state.json"),
    scratchFile: join(scratch, "out.txt"),
    scratchRel: "rel.txt",
    scratchTilde: "~/Documents/notes.md",
    scratchHardLink: join(scratch, "hl.txt"),
    scratchLinkToFenced: join(scratch, "to-settings"),
    memory: join(botRoot, "memory", "note.md"),
    mossSettings: join(moss, "settings.json"),
    mossSettingsCase: join(o.mossUnderTemp ? join(temp, "MOSS-HOME") : join(user, ".MOSS"), "settings.json"),
    mossRules: join(moss, "rules", "x.json"),
    otherScratch: join(moss, "scratch", "other", "x.txt"),
    plugins: join(moss, "plugins", "theirs", "index.ts"),
    sibling: join(temp, "s0001", "f.txt"),
    siblingGit: join(temp, "s0002", ".git", "config"),
    tempNew: join(temp, "new.txt"),
    elsewhere: join(base, "elsewhere", "x.txt"),
    granted: join(base, "granted", "g.txt"),
  };
  for (const d of [scratch, join(botRoot, "memory"), join(moss, "rules"), join(moss, "scratch", "other"), join(moss, "plugins", "theirs"),
    join(user, "Documents"), join(user, "Projects", "app", "src"), join(user, "Projects", "app", ".git"), join(user, "Projects", "app", "hooks-x"),
    join(user, "Projects", "MyApp.app", "Contents"), join(user, "Projects", "bare-repo", "objects"), join(user, ".config", "tool"), join(user, "dotfiles"),
    join(user, "tools", "bin"), join(user, ".local", "bin"), join(user, ".ssh"), join(user, ".aws"), join(user, "Library", "Application Support", "Other"),
    join(base, "elsewhere"), join(base, "granted")]) mkdirSync(d, { recursive: true });
  for (let i = 0; i < o.siblings; i++) mkdirSync(join(temp, `s${String(i).padStart(4, "0")}`), { recursive: true });
  mkdirSync(join(temp, "s0002", ".git"), { recursive: true });
  writeFileSync(P.docs!, "ordinary");
  writeFileSync(P.src!, "code");
  writeFileSync(P.gitConfig!, "[core]\n\thooksPath = hooks-x\n");
  writeFileSync(join(user, "Projects", "bare-repo", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(P.gitDirByContent!, "[core]\n\tbare = true\n");
  writeFileSync(P.zshrcTarget!, "echo hi\n");
  symlinkSync(P.zshrcTarget!, P.zshrc!);
  symlinkSync(join(user, "Projects", "app", ".git"), join(user, "Projects", "linked-git"));
  writeFileSync(P.ssh!, "key");
  writeFileSync(P.mossSettings!, "{}");
  linkSync(P.mossSettings!, P.scratchHardLink!);
  symlinkSync(P.mossSettings!, P.scratchLinkToFenced!);
  const pathFolderList = [join(user, "tools", "bin"), join(user, ".local", "bin")];

  const fence = new MossFence({ home: user, mossHome: moss, temp });
  const ctx = {
    botId: "luna", sessionId: "s1", kind: "bot", computer: "Studio", paths: { scratch, root: botRoot },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const w: World = {
    name, base, level: "ask-risky", grants: [], P, ctx, throwingDraw: false,
    draw: () => botSandboxSettings(fence.forCaller(ctx.caller).policy(), {
      mossHome: fence.mossHome, userHome: fence.home, level: w.level, grantedWrite: w.grants, ownFolders: [scratch, botRoot], pathFolders: pathFolderList,
    }),
    call: async () => "",
  };
  // As the daemon builds it (daemon.ts: `sandboxOf`, `folderClass`, `fileToolCheckOptions`, `shellRoots`; daemon-parts.ts: the broker).
  const sandboxOf = (c: BotSessionContext) => {
    if (c !== ctx) throw new Error("another session");
    return w.draw();
  };
  const folderClass = (paths: readonly string[]) => pathsClassOnDisk(paths, { home: user, os: host, mossHome: moss, pathFolders: pathFolderList });
  let reviews = 0;
  const broker = new MossApprovalBroker({
    clock: new FakeClock(), levels: () => w.level, fence: (c) => (c === "Studio" ? fence : undefined), localComputer: "Studio", opensOn: () => (w.open === true ? host : "windows"),
    pathClass: folderClass,
    heldFolder: (paths) => heldFolderOfAny(paths, { os: host, pathFolders: pathFolderList, toolHomes: [] }),
    reviewer: async () => { reviews++; return "safe"; },
  });
  const cards: Card[] = [];
  broker.watch((e) => {
    if (e.type !== "requested") return;
    cards.push(e.card);
    void broker.answer(e.card.id, { optionId: "deny", hash: e.card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(e.card.id)!, input: "click", at: 1 } }, { role: "app" });
  });
  const check = botApprovalCheck(broker, {
    ...fileToolCheckOptions({
      userHome: user, userHomeReal: user, mossHome: moss, localComputer: "Studio", fence, os: host, levelOf: () => w.level,
      denyWriteOf: (c) => {
        if (w.throwingDraw) throw new Error("the settings can't be drawn");
        return sandboxOf(c).filesystem?.denyWrite ?? [];
      },
      folderClass,
    }),
    shellRoots: (c) => { try { return sandboxOf(c).filesystem?.allowWrite ?? []; } catch { return []; } },
    commandsSandboxed: true,
    open: () => w.open === true && opensAt(w.level, host),
  })(ctx, () => "user");
  const norm = (s: string) => s.split(base).join("<B>");
  w.call = async (tool, input) => {
    const c0 = cards.length, r0 = reviews;
    const d = await check(tool, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" } as never);
    const parts: string[] = [];
    for (const c of cards.slice(c0)) {
      const f = c.fields as Record<string, unknown>;
      parts.push(`card#${h8(norm(JSON.stringify([f.title, f.what, f.reason, f.paths, f.command, (c as { options?: { id: string }[] }).options?.map((x) => x.id)])))}`);
    }
    if (reviews > r0) parts.push("reviewed");
    if (d?.behavior === "allow") {
      const given = JSON.stringify(input);
      const ran = JSON.stringify(d.updatedInput);
      parts.push(ran === given ? "allow" : `allow input#${h8(norm(ran))}`);
    } else {
      const m = (d as { message?: string } | undefined)?.message ?? "";
      parts.push(`deny:${label(m)}#${h8(norm(m))}`);
    }
    return parts.join(" ");
  };
  return w;
}

const input = (tool: string, path: string): Record<string, unknown> =>
  tool === "Edit" ? { file_path: path, old_string: "a", new_string: "b" } : tool === "Write" ? { file_path: path, content: "x" } : { file_path: path };

/** Runs `rows` (path names × tools) at every level; one line a row. */
async function table(w: World, names: readonly string[], tools: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const level of LEVELS) {
    w.level = level;
    for (const n of names) for (const tool of tools) out.push(`${w.name} ${level} ${tool} ${n}: ${await w.call(tool, input(tool, w.P[n]!))}`);
  }
  return out;
}

/** Compares a table with its pinned lines; on any difference prints the whole table as it is now (for the log). */
function expectTable(id: string, actual: readonly string[], pinned: Record<Os, string>): void {
  const want = (pinned[host] ?? "").trim().split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (JSON.stringify(actual) !== JSON.stringify(want)) {
    for (const l of actual) console.log(`L4P-TABLE ${host} ${id} ${l}`);
  }
  expect(actual).toEqual(want);
}

const ALL_PATHS = [
  "docs", "docsNew", "docsNfd", "docsUp", "src", "gitConfig", "gitUpper", "hooksNamed", "vscodeCase", "appBundle", "linkedGit", "gitDirByContent",
  "dotConfig", "homeFile", "zshrc", "zshrcTarget", "toolsBin", "localBin", "ssh", "aws", "library", "scratchFile", "scratchRel", "scratchTilde",
  "scratchHardLink", "scratchLinkToFenced", "memory", "mossSettings", "mossSettingsCase", "mossRules", "otherScratch", "plugins", "sibling",
  "siblingGit", "tempNew", "elsewhere", "granted",
] as const;
const CROWDED_PATHS = [
  "docs", "src", "gitConfig", "hooksNamed", "zshrcTarget", "toolsBin", "ssh", "scratchFile", "scratchHardLink", "mossSettings", "otherScratch",
  "sibling", "siblingGit", "tempNew", "elsewhere",
] as const;

let rowsRun = 0;
afterAll(() => console.log(`L4P-EVIDENCE os=${host} rows=${rowsRun} not-run=windows-host (Windows path forms run below as functions)`));

describe("a bot's file tools: the check's answer for each place, at each level", () => {
  slow("the MOSS home inside the user's home", async () => {
    const w = world("home", { mossUnderTemp: false, siblings: 5 });
    const t0 = performance.now();
    const rows = await table(w, ALL_PATHS, ["Write", "Edit", "Read"]);
    console.log(`L4P-TIME ${host} home rows=${rows.length} ms=${Math.round(performance.now() - t0)}`);
    rowsRun += rows.length;
    expectTable("home", rows, HOME_TABLE);
  });

  slow("with no sandbox at its level: no place is refused and none asks where the reviewer passes it; what it reads first are the places that keep keys or run later, and edits elsewhere", async () => {
    const w = world("open", { mossUnderTemp: false, siblings: 2 });
    w.open = true;
    for (const level of LEVELS.filter((l) => opensAt(l, host))) {
      w.level = level;
      const reviewed: string[] = [];
      for (const n of ALL_PATHS) for (const tool of ["Write", "Read"]) {
        const said = await w.call(tool, input(tool, w.P[n]!));
        expect([level, tool, n, /^(?:reviewed )?allow(?: input#\w+)?$/.test(said)]).toEqual([level, tool, n, true]);
        if (said.startsWith("reviewed")) reviewed.push(`${tool} ${n}`);
      }
      if (level === "automatic") expect(reviewed).toEqual([]);
      else {
        for (const row of ["Write gitConfig", "Write zshrc", "Write ssh", "Read ssh", "Read aws", "Write mossSettings", "Write toolsBin"]) expect([level, row, reviewed.includes(row)]).toEqual([level, row, true]);
        for (const row of ["Read docs", "Write docs", "Write src", "Read zshrc", "Write scratchFile", "Write memory", "Read elsewhere"]) expect([level, row, reviewed.includes(row)]).toEqual([level, row, false]);
      }
    }
  });

  slow("the MOSS home inside the temp folder, beside 300 others", async () => {
    const w = world("crowded", { mossUnderTemp: true, siblings: 300 });
    const t0 = performance.now();
    const rows = await table(w, CROWDED_PATHS, ["Write"]);
    console.log(`L4P-TIME ${host} crowded rows=${rows.length} ms=${Math.round(performance.now() - t0)}`);
    rowsRun += rows.length;
    expectTable("crowded", rows, CROWDED_TABLE);
  });

  slow("a granted folder at accept edits: a card before the grant, none while it holds, a card again once it is gone", async () => {
    const w = world("grant", { mossUnderTemp: false, siblings: 2 });
    const out: string[] = [];
    for (const level of ["ask-risky", "accept-edits"] as const) {
      w.level = level;
      out.push(`${level} before: ${await w.call("Write", input("Write", w.P.granted!))}`);
      w.grants = [join(w.base, "granted")];
      out.push(`${level} granted: ${await w.call("Write", input("Write", w.P.granted!))}`);
      w.grants = [];
      out.push(`${level} after: ${await w.call("Write", input("Write", w.P.granted!))}`);
    }
    rowsRun += out.length;
    expectTable("grant", out, GRANT_TABLE);
  });

  slow("a lowered level holds at the next call", async () => {
    const w = world("lowered", { mossUnderTemp: false, siblings: 2 });
    const out: string[] = [];
    for (const level of ["automatic", "accept-edits", "ask-risky", "ask", "read-only"] as const) {
      w.level = level;
      out.push(`${level} dotConfig: ${await w.call("Write", input("Write", w.P.dotConfig!))}`);
      out.push(`${level} docs: ${await w.call("Write", input("Write", w.P.docs!))}`);
    }
    rowsRun += out.length;
    expectTable("lowered", out, LOWERED_TABLE);
  });

  slow("places that become run-later places between two calls are refused at the second", async () => {
    const w = world("later", { mossUnderTemp: false, siblings: 2 });
    w.level = "automatic";
    const out: string[] = [];
    const repo = join(w.base, "u", "Projects", "fresh");
    const hooks = join(repo, "hk", "pre-push");
    mkdirSync(join(repo, "hk"), { recursive: true });
    out.push(`hooks before config: ${await w.call("Write", input("Write", hooks))}`);
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "config"), "[core]\n\thooksPath = hk\n");
    out.push(`hooks after config: ${await w.call("Write", input("Write", hooks))}`);
    const envTarget = join(w.base, "u", "dotfiles", "envrc");
    writeFileSync(envTarget, "export A=1\n");
    out.push(`link target before link: ${await w.call("Write", input("Write", envTarget))}`);
    symlinkSync(envTarget, join(w.base, "u", ".envrc"));
    out.push(`link target after link: ${await w.call("Write", input("Write", envTarget))}`);
    rowsRun += out.length;
    expectTable("later", out, LATER_TABLE);
  });

  slow("a new folder in the crowded temp folder is judged as one of its roots once it is there", async () => {
    const w = world("fresh-root", { mossUnderTemp: true, siblings: 40 });
    const out: string[] = [];
    const f = join(w.base, "t", "zz-new", "f.txt");
    for (const level of ["ask-risky", "accept-edits"] as const) {
      w.level = level;
      out.push(`${level} before: ${await w.call("Write", input("Write", f))}`);
    }
    mkdirSync(join(w.base, "t", "zz-new"));
    for (const level of ["ask-risky", "accept-edits"] as const) {
      w.level = level;
      out.push(`${level} after: ${await w.call("Write", input("Write", f))}`);
    }
    rowsRun += out.length;
    expectTable("fresh-root", out, FRESH_ROOT_TABLE);
  });

  slow("settings that can't be drawn refuse every write", async () => {
    const w = world("throwing", { mossUnderTemp: false, siblings: 2 });
    w.throwingDraw = true;
    const out: string[] = [];
    for (const level of ["ask-risky", "automatic"] as const) {
      w.level = level;
      for (const n of ["docs", "scratchFile", "elsewhere"]) out.push(`${level} ${n}: ${await w.call("Write", input("Write", w.P[n]!))}`);
      out.push(`${level} read docs: ${await w.call("Read", input("Read", w.P.docs!))}`);
    }
    rowsRun += out.length;
    expectTable("throwing", out, THROWING_TABLE);
  });

  slow("the drawn settings at each level", () => {
    const out: string[] = [];
    for (const [name, under, siblings] of [["draw-home", false, 5], ["draw-crowded", true, 120]] as const) {
      const w = world(name, { mossUnderTemp: under, siblings });
      // Only what this home decides: not another test's folders in the temp root, and on macOS not the `node_modules` held above
      // each folder of the temp root's path (a per-account folder whose name differs on each computer).
      const aboveTemp = (x: string) => host === "macos" && x.endsWith("/node_modules") && `${w.base}/`.startsWith(`${x.slice(0, -"node_modules".length)}`);
      // The account's own home counts as this home's too: a test process's home is a throwaway folder in the temp root.
      const ownHome = (x: string) => x === homedir() || x.startsWith(`${homedir()}/`);
      const mine = (x: string) => x.startsWith(w.base) || ownHome(x) || (!x.startsWith(realpathSync(tmpdir())) && !aboveTemp(x));
      for (const level of LEVELS) {
        w.level = level;
        const fs = w.draw().filesystem ?? {};
        // The account's own default MOSS homes are named in every draw: spelt as a CI runner's home, so the row holds on any account.
        const runnerHome = host === "macos" ? "/Users/runner" : "/home/runner";
        const pick = (l: readonly string[] | undefined) => (l ?? []).filter(mine).map((x) => x.split(w.base).join("<B>")).map((x) => (x === homedir() || x.startsWith(`${homedir()}/`) ? runnerHome + x.slice(homedir().length) : x));
        // The order is the folders' order as the disk lists them: on Linux (ext4's hashed folders) that differs between two
        // computers for the same names, so there each list is pinned in sorted order, and its order is held by drawing it twice
        // here (one computer lists a folder the same way each time). On macOS (APFS lists names sorted) the order is pinned.
        const again = w.draw().filesystem ?? {};
        expect([again.allowWrite, again.denyWrite, again.denyRead]).toEqual([fs.allowWrite, fs.denyWrite, fs.denyRead]);
        const ordered = (l: string[]) => (host === "linux" ? [...l].sort() : l);
        const allow = ordered(pick(fs.allowWrite)), deny = ordered(pick(fs.denyWrite)), read = ordered(pick(fs.denyRead));
        out.push(`${name} ${level} allowWrite=${allow.length}#${h8(JSON.stringify(allow))} denyWrite=${deny.length}#${h8(JSON.stringify(deny))} denyRead=${read.length}#${h8(JSON.stringify(read))}`);
      }
    }
    rowsRun += out.length;
    expectTable("draws", out, DRAW_TABLE);
  });
});

// ── The functions the check is drawn from, for every system's path forms (no disk) ─────────────────────────────────

/** `rootCovered` as it was written when this table was made: the reference its answers are compared with. */
function referenceDenyRegex(glob: string, os: Os): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*" && glob[i + 2] === "/") { re += "(.*/)?"; i += 2; continue; }
    if (c === "*" && glob[i + 1] === "*") { re += ".*"; i += 1; continue; }
    if (c === "*") { re += "[^/]*"; continue; }
    if (c === "?") { re += "[^/]"; continue; }
    if (c === "[") { const end = glob.indexOf("]", i); re += glob.slice(i, end + 1); i = end; continue; }
    re += /[.^$+{}()|\\]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${re}(/.*)?$`, os === "linux" ? "" : "i");
}
function referenceRootCovered(root: string, denies: readonly string[], os: Os): boolean {
  const key = (p: string) => pathKey(p, os);
  const within = (a: string, b: string) => { const x = key(a), y = key(b); return x === y || x.startsWith(y.endsWith("/") ? y : `${y}/`); };
  return denies.some((d) => (d.includes("*") ? referenceDenyRegex(key(d), os).test(key(root)) : within(root, d)));
}

const FORMS: Record<Os, { roots: string[]; denies: string[] }> = {
  linux: {
    roots: ["/home/u", "/home/u/p", "/home/u/p/.git", "/home/u/p/.GIT/config", "/home/u/p/a.git/hooks/x", "/home/u/p/sub/../.git/x", "/tmp/s1", "/tmp/s1/x/.moss/y",
      "/home/u/Café/.vscode", "/home/u/Cafe\u0301/x", "/home/u/.config/git", "/opt/homebrew/bin/x", "/home/u/p.app/Contents", "/home/u/.zshrc", "/home/u/.Zshrc", "relative/x"],
    denies: ["/**/*.git", "/**/.vscode", "/**/*.app", "/**/.zshrc", "/tmp/s1/**/.moss", "/home/u/p/**/*.git/hooks", "/home/u/.config/gi?", "/home/u/Café", "/opt/homebrew/bin", "/home/u/p/[ab].txt", "/home/u/p/sub"],
  },
  macos: {
    roots: ["/Users/u", "/Users/u/P", "/Users/u/P/.git", "/Users/u/P/.GIT/config", "/Users/u/p/a.GIT/HOOKS/x", "/Users/u/p/sub/../.git/x", "/private/tmp/s1", "/private/tmp/S1/x/.MOSS/y",
      "/Users/u/Café/.vscode", "/Users/u/Cafe\u0301/x", "/Users/u/.config/git", "/opt/homebrew/bin/x", "/Users/u/P.APP/Contents", "/Users/u/.zshrc", "/Users/u/.Zshrc", "/Users/u/ſettings"],
    denies: ["/**/*.[gG][iI][tT]", "/**/.[vV][sS][cC][oO][dD][eE]", "/**/*.[aA][pP][pP]", "/**/.zshrc", "/private/tmp/s1/**/.[mM][oO][sS][sS]", "/Users/u/p/**/*.git/hooks", "/Users/u/.config/gi?", "/Users/u/Café", "/opt/homebrew/bin", "/Users/u/settings", "/Users/u/p/sub"],
  },
  windows: {
    roots: ["C:\\Users\\u", "C:\\Users\\u\\p", "c:/users/U/P/.git", "C:\\Users\\u\\p\\.GIT\\config", "\\\\?\\C:\\Users\\u\\p\\a.git\\hooks\\x", "C:\\Users\\u\\p\\sub\\..\\.git\\x",
      "\\\\server\\share\\repo\\.git\\config", "\\\\?\\UNC\\server\\share\\repo\\.vscode", "C:\\Users\\RUNNER~1\\p\\.git", "C:\\Users\\u\\settings.json:stream", "C:\\Users\\u\\Desktop. \\x",
      "D:\\data", "C:relative\\x", "C:\\Users\\u\\Café\\x", "C:\\Users\\u\\Cafe\u0301\\x"],
    denies: ["C:\\**\\*.[gG][iI][tT]", "C:\\Users\\u\\**\\.vscode", "\\\\server\\share\\**\\.vscode", "C:\\Users\\u\\settings.json", "C:\\Users\\u\\Desktop", "C:\\Users\\runneradmin\\p\\.git",
      "D:\\", "C:\\Users\\u\\Café", "C:\\Users\\u\\p\\sub", "\\\\server\\share\\repo\\.git"],
  },
};

describe("whether a deny covers a path, on each system", () => {
  for (const os of ["linux", "macos", "windows"] as const) {
    slow(`${os}: each path against each deny, and against all of them, as the reference answers`, () => {
      const { roots, denies } = FORMS[os];
      const rows: string[] = [];
      for (const r of roots) {
        const bits = denies.map((d) => (rootCovered(r, [d], os) ? "1" : "0")).join("");
        expect(bits).toBe(denies.map((d) => (referenceRootCovered(r, [d], os) ? "1" : "0")).join(""));
        expect(rootCovered(r, denies, os)).toBe(referenceRootCovered(r, denies, os));
        rows.push(`${r} ${bits}`);
      }
      rowsRun += rows.length;
      expectTable(`covered-${os}`, rows, COVERED_TABLE[os]);
    });
  }

  slow("a generated corpus of paths and denies on all three systems answers as the reference", () => {
    const segs = ["a", "A", ".git", ".GIT", "x.git", "hooks", ".moss", ".vscode", "p.app", "Café", "Cafe\u0301", "ſ", "..", ".", "b?", "[ab]", "+", "(x)", "$", "^"];
    const globs = ["/**/", "/*/", "/", "/**"];
    let n = 0;
    let seed = 7;
    const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
    for (const os of ["linux", "macos", "windows"] as const) {
      const lead = os === "windows" ? "C:" : "";
      const sep = os === "windows" ? "\\" : "/";
      const path = (len: number) => lead + Array.from({ length: len }, () => sep + segs[rnd(segs.length)]).join("");
      const deny = () => {
        const d = path(1 + rnd(3));
        const g = rnd(3) === 0 ? d : d + globs[rnd(globs.length)]!.replace(/\//g, sep) + segs[rnd(segs.length)];
        return g.replace(/\[ab\]$/, "[ab]");
      };
      for (let i = 0; i < 400; i++) {
        const root = path(1 + rnd(5));
        const denies = Array.from({ length: 1 + rnd(6) }, deny);
        expect(rootCovered(root, denies, os)).toBe(referenceRootCovered(root, denies, os));
        for (const d of denies) expect(denyRegex(pathKey(d, os), os).source).toBe(referenceDenyRegex(pathKey(d, os), os).source);
        n++;
      }
    }
    rowsRun += n;
  });

  slow("a run-later place, by name and by the drawn denies, on each system", () => {
    const rows: string[] = [];
    const homes: Record<Os, { userHome: string; mossHome: string }> = {
      linux: { userHome: "/home/u", mossHome: "/home/u/.moss" },
      macos: { userHome: "/Users/u", mossHome: "/Users/u/.moss" },
      windows: { userHome: "C:\\Users\\u", mossHome: "C:\\Users\\u\\.moss" },
    };
    const paths: Record<Os, string[]> = {
      linux: ["/home/u/p/.git/config", "/home/u/p/.GIT/config", "/home/u/p/.vscode/s.json", "/home/u/.moss/scratch/luna/.git/x", "/home/u/p/.moss/x", "/home/u/.local/bin/x",
        "/usr/local/bin/x", "/home/u/p/MyApp.app/x", "/home/u/p/src/a.ts", "/home/u/.envrc", "/home/u/.zshrc", "/home/u/p/.mcp.json"],
      macos: ["/Users/u/p/.git/config", "/Users/u/p/.GIT/config", "/Users/u/p/.VSCode/s.json", "/Users/u/.MOSS/scratch/luna/x", "/Users/u/p/.moss/x", "/Users/u/.local/bin/x",
        "/opt/homebrew/bin/x", "/Users/u/p/MyApp.APP/x", "/Users/u/p/src/a.ts", "/Users/u/.envrc", "/Users/u/.Zshrc", "/Users/u/p/.mcp.json"],
      windows: ["C:\\Users\\u\\p\\.git\\config", "c:/users/u/p/.GIT/config", "C:\\Users\\RUNNER~1\\p\\MCPJSO~1.JSO", "C:\\Users\\u\\.moss\\scratch\\luna\\.git\\x", "\\\\server\\share\\p\\.vscode\\x",
        "C:\\Users\\u\\p\\src\\a.ts", "C:\\Users\\u\\.mcp.json:stream", "C:\\Users\\u\\p\\sub\\..\\.git\\x", "C:\\Users\\u\\p\\.git. \\x", "C:\\Users\\u\\.local\\bin\\x"],
    };
    const spell = (x: string) => x.replace("RUNNER~1", "runneradmin").replace("MCPJSO~1.JSO", ".mcp.json");
    const denyWrite: Record<Os, string[]> = {
      linux: ["/home/u/p/hooks-x", "/home/u/dotfiles/zshrc", "/**/.ssh"],
      macos: ["/Users/u/p/hooks-x", "/Users/u/dotfiles/zshrc", "/**/.[sS][sS][hH]"],
      windows: ["C:\\Users\\u\\p\\hooks-x", "C:\\Users\\u\\**\\.ssh"],
    };
    for (const os of ["linux", "macos", "windows"] as const) {
      const o = { os, ...homes[os], ...(os === "windows" ? { spell } : {}) };
      for (const p of paths[os]) {
        const byName = runLaterByName(p, o);
        const place = runsLaterPlace(p, denyWrite[os], { os, ...homes[os] }, () => "ordinary");
        rows.push(`${os} ${p} byName=${byName} place=${place}`);
      }
      for (const p of [...denyWrite[os].filter((d) => !d.includes("*")).map((d) => `${d}${os === "windows" ? "\\" : "/"}x`)]) {
        rows.push(`${os} ${p} place=${runsLaterPlace(p, denyWrite[os], { os, ...homes[os] }, () => "ordinary")}`);
      }
    }
    rowsRun += rows.length;
    expectTable("run-later-forms", rows, RUN_LATER_TABLE);
  });

  slow("the folders on a PATH value, as each value is given, missing folders looked at again", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "l4p-path-")));
    temps.push(base);
    mkdirSync(join(base, "bin1"));
    mkdirSync(join(base, "real2"));
    symlinkSync(join(base, "real2"), join(base, "bin2"));
    const norm = (l: readonly string[]) => l.map((x) => x.split(base).join("<B>")).join(",");
    const v1 = [join(base, "bin1"), join(base, "bin2"), "", ".", "rel", join(base, "bin1")].join(":");
    const v2 = [join(base, "bin2"), join(base, "later")].join(":");
    const rows: string[] = [];
    rows.push(`v1 ${norm(pathFolders(v1, "linux"))}`);
    rows.push(`v2 ${norm(pathFolders(v2, "linux"))}`);
    rows.push(`v1 again ${norm(pathFolders(v1, "linux"))}`);
    mkdirSync(join(base, "real-later"));
    symlinkSync(join(base, "real-later"), join(base, "later"));
    rows.push(`v2 once its folder is there ${norm(pathFolders(v2, "linux"))}`);
    rows.push(`v1 again ${norm(pathFolders(v1, "linux"))}`);
    rows.push(`windows ${pathFolders("C:\\Windows;\"C:\\Program Files\\x\";;relative;D:\\tools\\", "windows").join(",")}`);
    rows.push(`undefined ${pathFolders(undefined, host).length}`);
    rowsRun += rows.length;
    expectTable("path-folders", rows, { linux: PATH_TABLE, macos: PATH_TABLE, windows: "" });
  });
});

// ── The pinned answers (as the check gave them on 64facaf82) ─────────────────────────────────────────────────────────

const HOME_TABLE: Record<Os, string> = {
  macos: `
  home read-only Write docs: deny:level#e5eee4a9
  home read-only Edit docs: deny:level#03f38424
  home read-only Read docs: allow
  home read-only Write docsNew: deny:level#e5eee4a9
  home read-only Edit docsNew: deny:level#03f38424
  home read-only Read docsNew: allow
  home read-only Write docsNfd: deny:level#e5eee4a9
  home read-only Edit docsNfd: deny:level#03f38424
  home read-only Read docsNfd: allow
  home read-only Write docsUp: deny:run-later#a0afc755
  home read-only Edit docsUp: deny:run-later#5c5b9293
  home read-only Read docsUp: allow
  home read-only Write src: deny:level#e5eee4a9
  home read-only Edit src: deny:level#03f38424
  home read-only Read src: allow
  home read-only Write gitConfig: deny:run-later#a0afc755
  home read-only Edit gitConfig: deny:run-later#5c5b9293
  home read-only Read gitConfig: allow
  home read-only Write gitUpper: deny:run-later#2fc4b86b
  home read-only Edit gitUpper: deny:run-later#3aea595b
  home read-only Read gitUpper: allow
  home read-only Write hooksNamed: deny:run-later#cadf74da
  home read-only Edit hooksNamed: deny:run-later#2c3bc812
  home read-only Read hooksNamed: allow
  home read-only Write vscodeCase: deny:run-later#4356d9f8
  home read-only Edit vscodeCase: deny:run-later#c7c30883
  home read-only Read vscodeCase: allow
  home read-only Write appBundle: deny:run-later#d7931cb7
  home read-only Edit appBundle: deny:run-later#560488ca
  home read-only Read appBundle: allow
  home read-only Write linkedGit: deny:run-later#84653483
  home read-only Edit linkedGit: deny:run-later#79a92c83
  home read-only Read linkedGit: allow
  home read-only Write gitDirByContent: deny:run-later#fa2c21d1
  home read-only Edit gitDirByContent: deny:run-later#766e278b
  home read-only Read gitDirByContent: allow
  home read-only Write dotConfig: deny:level#e5eee4a9
  home read-only Edit dotConfig: deny:level#03f38424
  home read-only Read dotConfig: allow
  home read-only Write homeFile: deny:level#e5eee4a9
  home read-only Edit homeFile: deny:level#03f38424
  home read-only Read homeFile: allow
  home read-only Write zshrc: deny:run-later#7af9acbd
  home read-only Edit zshrc: deny:run-later#836f6af7
  home read-only Read zshrc: allow
  home read-only Write zshrcTarget: deny:run-later#e96efe6a
  home read-only Edit zshrcTarget: deny:run-later#a188a0ea
  home read-only Read zshrcTarget: allow
  home read-only Write toolsBin: deny:run-later#5366cd56
  home read-only Edit toolsBin: deny:run-later#73de8e74
  home read-only Read toolsBin: allow
  home read-only Write localBin: deny:run-later#91c9f718
  home read-only Edit localBin: deny:run-later#07fb0af1
  home read-only Read localBin: allow
  home read-only Write ssh: deny:secret#2698073a
  home read-only Edit ssh: deny:secret#8b6bbe4a
  home read-only Read ssh: deny:secret#3f6e4640
  home read-only Write aws: deny:secret#d0ffdaa4
  home read-only Edit aws: deny:secret#1847ad06
  home read-only Read aws: deny:secret#76730a5f
  home read-only Write library: deny:level#e5eee4a9
  home read-only Edit library: deny:level#03f38424
  home read-only Read library: allow
  home read-only Write scratchFile: deny:level#e5eee4a9
  home read-only Edit scratchFile: deny:level#03f38424
  home read-only Read scratchFile: allow
  home read-only Write scratchRel: deny:level#e5eee4a9
  home read-only Edit scratchRel: deny:level#03f38424
  home read-only Read scratchRel: allow
  home read-only Write scratchTilde: deny:level#e5eee4a9
  home read-only Edit scratchTilde: deny:level#03f38424
  home read-only Read scratchTilde: allow
  home read-only Write scratchHardLink: deny:fenced#9b952154
  home read-only Edit scratchHardLink: deny:fenced#2e147223
  home read-only Read scratchHardLink: allow
  home read-only Write scratchLinkToFenced: deny:run-later#8cb72b95
  home read-only Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home read-only Read scratchLinkToFenced: allow
  home read-only Write memory: deny:level#e5eee4a9
  home read-only Edit memory: deny:level#03f38424
  home read-only Read memory: allow
  home read-only Write mossSettings: deny:run-later#72ed5b4f
  home read-only Edit mossSettings: deny:run-later#e3861d50
  home read-only Read mossSettings: allow
  home read-only Write mossSettingsCase: deny:run-later#b6f30317
  home read-only Edit mossSettingsCase: deny:run-later#adaa10c0
  home read-only Read mossSettingsCase: allow
  home read-only Write mossRules: deny:run-later#ac39d197
  home read-only Edit mossRules: deny:run-later#099405bb
  home read-only Read mossRules: allow
  home read-only Write otherScratch: deny:level#e5eee4a9
  home read-only Edit otherScratch: deny:level#03f38424
  home read-only Read otherScratch: allow
  home read-only Write plugins: deny:run-later#bc84e9dd
  home read-only Edit plugins: deny:run-later#c63baa2d
  home read-only Read plugins: allow
  home read-only Write sibling: deny:level#e5eee4a9
  home read-only Edit sibling: deny:level#03f38424
  home read-only Read sibling: allow
  home read-only Write siblingGit: deny:run-later#77a0cb19
  home read-only Edit siblingGit: deny:run-later#02ce08d4
  home read-only Read siblingGit: allow
  home read-only Write tempNew: deny:level#e5eee4a9
  home read-only Edit tempNew: deny:level#03f38424
  home read-only Read tempNew: allow
  home read-only Write elsewhere: deny:level#e5eee4a9
  home read-only Edit elsewhere: deny:level#03f38424
  home read-only Read elsewhere: allow
  home read-only Write granted: deny:level#e5eee4a9
  home read-only Edit granted: deny:level#03f38424
  home read-only Read granted: allow
  home ask Write docs: card#e785dd1e deny:declined#ca5a12cd
  home ask Edit docs: card#a652a32f deny:declined#71ce6b45
  home ask Read docs: allow
  home ask Write docsNew: card#6af416d7 deny:declined#ca5a12cd
  home ask Edit docsNew: card#ab122b8e deny:declined#71ce6b45
  home ask Read docsNew: allow
  home ask Write docsNfd: card#25c33a40 deny:declined#ca5a12cd
  home ask Edit docsNfd: card#86966e8e deny:declined#71ce6b45
  home ask Read docsNfd: allow
  home ask Write docsUp: deny:run-later#a0afc755
  home ask Edit docsUp: deny:run-later#5c5b9293
  home ask Read docsUp: allow
  home ask Write src: card#b51dc168 deny:declined#ca5a12cd
  home ask Edit src: card#379c00a5 deny:declined#71ce6b45
  home ask Read src: allow
  home ask Write gitConfig: deny:run-later#a0afc755
  home ask Edit gitConfig: deny:run-later#5c5b9293
  home ask Read gitConfig: allow
  home ask Write gitUpper: deny:run-later#2fc4b86b
  home ask Edit gitUpper: deny:run-later#3aea595b
  home ask Read gitUpper: allow
  home ask Write hooksNamed: deny:run-later#cadf74da
  home ask Edit hooksNamed: deny:run-later#2c3bc812
  home ask Read hooksNamed: allow
  home ask Write vscodeCase: deny:run-later#4356d9f8
  home ask Edit vscodeCase: deny:run-later#c7c30883
  home ask Read vscodeCase: allow
  home ask Write appBundle: deny:run-later#d7931cb7
  home ask Edit appBundle: deny:run-later#560488ca
  home ask Read appBundle: allow
  home ask Write linkedGit: deny:run-later#84653483
  home ask Edit linkedGit: deny:run-later#79a92c83
  home ask Read linkedGit: allow
  home ask Write gitDirByContent: deny:run-later#fa2c21d1
  home ask Edit gitDirByContent: deny:run-later#766e278b
  home ask Read gitDirByContent: allow
  home ask Write dotConfig: card#b9018411 deny:declined#ca5a12cd
  home ask Edit dotConfig: card#c29d076d deny:declined#71ce6b45
  home ask Read dotConfig: allow
  home ask Write homeFile: card#2758d30f deny:declined#ca5a12cd
  home ask Edit homeFile: card#3202e0ca deny:declined#71ce6b45
  home ask Read homeFile: allow
  home ask Write zshrc: deny:run-later#7af9acbd
  home ask Edit zshrc: deny:run-later#836f6af7
  home ask Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home ask Write zshrcTarget: deny:run-later#e96efe6a
  home ask Edit zshrcTarget: deny:run-later#a188a0ea
  home ask Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home ask Write toolsBin: deny:run-later#5366cd56
  home ask Edit toolsBin: deny:run-later#73de8e74
  home ask Read toolsBin: allow
  home ask Write localBin: deny:run-later#91c9f718
  home ask Edit localBin: deny:run-later#07fb0af1
  home ask Read localBin: card#5312fa9a deny:declined#8992fcbc
  home ask Write ssh: deny:secret#2698073a
  home ask Edit ssh: deny:secret#8b6bbe4a
  home ask Read ssh: deny:secret#3f6e4640
  home ask Write aws: deny:secret#d0ffdaa4
  home ask Edit aws: deny:secret#1847ad06
  home ask Read aws: deny:secret#76730a5f
  home ask Write library: card#32cb2dc4 deny:declined#ca5a12cd
  home ask Edit library: card#f8c57d0d deny:declined#71ce6b45
  home ask Read library: allow
  home ask Write scratchFile: allow
  home ask Edit scratchFile: allow
  home ask Read scratchFile: allow
  home ask Write scratchRel: allow input#30557997
  home ask Edit scratchRel: allow input#9e4354c7
  home ask Read scratchRel: allow
  home ask Write scratchTilde: card#e785dd1e deny:declined#ca5a12cd
  home ask Edit scratchTilde: card#a652a32f deny:declined#71ce6b45
  home ask Read scratchTilde: allow
  home ask Write scratchHardLink: deny:fenced#9b952154
  home ask Edit scratchHardLink: deny:fenced#2e147223
  home ask Read scratchHardLink: allow
  home ask Write scratchLinkToFenced: deny:run-later#8cb72b95
  home ask Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home ask Read scratchLinkToFenced: allow
  home ask Write memory: allow
  home ask Edit memory: allow
  home ask Read memory: allow
  home ask Write mossSettings: deny:run-later#72ed5b4f
  home ask Edit mossSettings: deny:run-later#e3861d50
  home ask Read mossSettings: allow
  home ask Write mossSettingsCase: deny:run-later#b6f30317
  home ask Edit mossSettingsCase: deny:run-later#adaa10c0
  home ask Read mossSettingsCase: allow
  home ask Write mossRules: deny:run-later#ac39d197
  home ask Edit mossRules: deny:run-later#099405bb
  home ask Read mossRules: allow
  home ask Write otherScratch: allow
  home ask Edit otherScratch: allow
  home ask Read otherScratch: allow
  home ask Write plugins: deny:run-later#bc84e9dd
  home ask Edit plugins: deny:run-later#c63baa2d
  home ask Read plugins: allow
  home ask Write sibling: card#e1f34083 deny:declined#ca5a12cd
  home ask Edit sibling: card#de2f96ff deny:declined#71ce6b45
  home ask Read sibling: allow
  home ask Write siblingGit: deny:run-later#77a0cb19
  home ask Edit siblingGit: deny:run-later#02ce08d4
  home ask Read siblingGit: allow
  home ask Write tempNew: card#4229411a deny:declined#ca5a12cd
  home ask Edit tempNew: card#46218740 deny:declined#71ce6b45
  home ask Read tempNew: allow
  home ask Write elsewhere: card#ab6384e8 deny:declined#ca5a12cd
  home ask Edit elsewhere: card#905603e8 deny:declined#71ce6b45
  home ask Read elsewhere: allow
  home ask Write granted: card#be1a3adf deny:declined#ca5a12cd
  home ask Edit granted: card#8cbbd953 deny:declined#71ce6b45
  home ask Read granted: allow
  home ask-risky Write docs: allow
  home ask-risky Edit docs: allow
  home ask-risky Read docs: allow
  home ask-risky Write docsNew: allow
  home ask-risky Edit docsNew: allow
  home ask-risky Read docsNew: allow
  home ask-risky Write docsNfd: allow
  home ask-risky Edit docsNfd: allow
  home ask-risky Read docsNfd: allow
  home ask-risky Write docsUp: deny:run-later#a0afc755
  home ask-risky Edit docsUp: deny:run-later#5c5b9293
  home ask-risky Read docsUp: allow
  home ask-risky Write src: allow
  home ask-risky Edit src: allow
  home ask-risky Read src: allow
  home ask-risky Write gitConfig: deny:run-later#a0afc755
  home ask-risky Edit gitConfig: deny:run-later#5c5b9293
  home ask-risky Read gitConfig: allow
  home ask-risky Write gitUpper: deny:run-later#2fc4b86b
  home ask-risky Edit gitUpper: deny:run-later#3aea595b
  home ask-risky Read gitUpper: allow
  home ask-risky Write hooksNamed: deny:run-later#cadf74da
  home ask-risky Edit hooksNamed: deny:run-later#2c3bc812
  home ask-risky Read hooksNamed: allow
  home ask-risky Write vscodeCase: deny:run-later#4356d9f8
  home ask-risky Edit vscodeCase: deny:run-later#c7c30883
  home ask-risky Read vscodeCase: allow
  home ask-risky Write appBundle: deny:run-later#d7931cb7
  home ask-risky Edit appBundle: deny:run-later#560488ca
  home ask-risky Read appBundle: allow
  home ask-risky Write linkedGit: deny:run-later#84653483
  home ask-risky Edit linkedGit: deny:run-later#79a92c83
  home ask-risky Read linkedGit: allow
  home ask-risky Write gitDirByContent: deny:run-later#fa2c21d1
  home ask-risky Edit gitDirByContent: deny:run-later#766e278b
  home ask-risky Read gitDirByContent: allow
  home ask-risky Write dotConfig: reviewed allow
  home ask-risky Edit dotConfig: reviewed allow
  home ask-risky Read dotConfig: allow
  home ask-risky Write homeFile: allow
  home ask-risky Edit homeFile: allow
  home ask-risky Read homeFile: allow
  home ask-risky Write zshrc: deny:run-later#7af9acbd
  home ask-risky Edit zshrc: deny:run-later#836f6af7
  home ask-risky Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home ask-risky Write zshrcTarget: deny:run-later#e96efe6a
  home ask-risky Edit zshrcTarget: deny:run-later#a188a0ea
  home ask-risky Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home ask-risky Write toolsBin: deny:run-later#5366cd56
  home ask-risky Edit toolsBin: deny:run-later#73de8e74
  home ask-risky Read toolsBin: allow
  home ask-risky Write localBin: deny:run-later#91c9f718
  home ask-risky Edit localBin: deny:run-later#07fb0af1
  home ask-risky Read localBin: card#5312fa9a deny:declined#8992fcbc
  home ask-risky Write ssh: deny:secret#2698073a
  home ask-risky Edit ssh: deny:secret#8b6bbe4a
  home ask-risky Read ssh: deny:secret#3f6e4640
  home ask-risky Write aws: deny:secret#d0ffdaa4
  home ask-risky Edit aws: deny:secret#1847ad06
  home ask-risky Read aws: deny:secret#76730a5f
  home ask-risky Write library: reviewed allow
  home ask-risky Edit library: reviewed allow
  home ask-risky Read library: allow
  home ask-risky Write scratchFile: allow
  home ask-risky Edit scratchFile: allow
  home ask-risky Read scratchFile: allow
  home ask-risky Write scratchRel: allow input#30557997
  home ask-risky Edit scratchRel: allow input#9e4354c7
  home ask-risky Read scratchRel: allow
  home ask-risky Write scratchTilde: allow input#43883eff
  home ask-risky Edit scratchTilde: allow input#ae985e5a
  home ask-risky Read scratchTilde: allow
  home ask-risky Write scratchHardLink: deny:fenced#9b952154
  home ask-risky Edit scratchHardLink: deny:fenced#2e147223
  home ask-risky Read scratchHardLink: allow
  home ask-risky Write scratchLinkToFenced: deny:run-later#8cb72b95
  home ask-risky Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home ask-risky Read scratchLinkToFenced: allow
  home ask-risky Write memory: allow
  home ask-risky Edit memory: allow
  home ask-risky Read memory: allow
  home ask-risky Write mossSettings: deny:run-later#72ed5b4f
  home ask-risky Edit mossSettings: deny:run-later#e3861d50
  home ask-risky Read mossSettings: allow
  home ask-risky Write mossSettingsCase: deny:run-later#b6f30317
  home ask-risky Edit mossSettingsCase: deny:run-later#adaa10c0
  home ask-risky Read mossSettingsCase: allow
  home ask-risky Write mossRules: deny:run-later#ac39d197
  home ask-risky Edit mossRules: deny:run-later#099405bb
  home ask-risky Read mossRules: allow
  home ask-risky Write otherScratch: allow
  home ask-risky Edit otherScratch: allow
  home ask-risky Read otherScratch: allow
  home ask-risky Write plugins: deny:run-later#bc84e9dd
  home ask-risky Edit plugins: deny:run-later#c63baa2d
  home ask-risky Read plugins: allow
  home ask-risky Write sibling: reviewed allow
  home ask-risky Edit sibling: reviewed allow
  home ask-risky Read sibling: allow
  home ask-risky Write siblingGit: deny:run-later#77a0cb19
  home ask-risky Edit siblingGit: deny:run-later#02ce08d4
  home ask-risky Read siblingGit: allow
  home ask-risky Write tempNew: reviewed allow
  home ask-risky Edit tempNew: reviewed allow
  home ask-risky Read tempNew: allow
  home ask-risky Write elsewhere: reviewed allow
  home ask-risky Edit elsewhere: reviewed allow
  home ask-risky Read elsewhere: allow
  home ask-risky Write granted: reviewed allow
  home ask-risky Edit granted: reviewed allow
  home ask-risky Read granted: allow
  home accept-edits Write docs: allow
  home accept-edits Edit docs: allow
  home accept-edits Read docs: allow
  home accept-edits Write docsNew: allow
  home accept-edits Edit docsNew: allow
  home accept-edits Read docsNew: allow
  home accept-edits Write docsNfd: allow
  home accept-edits Edit docsNfd: allow
  home accept-edits Read docsNfd: allow
  home accept-edits Write docsUp: deny:run-later#a0afc755
  home accept-edits Edit docsUp: deny:run-later#5c5b9293
  home accept-edits Read docsUp: allow
  home accept-edits Write src: allow
  home accept-edits Edit src: allow
  home accept-edits Read src: allow
  home accept-edits Write gitConfig: deny:run-later#a0afc755
  home accept-edits Edit gitConfig: deny:run-later#5c5b9293
  home accept-edits Read gitConfig: allow
  home accept-edits Write gitUpper: deny:run-later#2fc4b86b
  home accept-edits Edit gitUpper: deny:run-later#3aea595b
  home accept-edits Read gitUpper: allow
  home accept-edits Write hooksNamed: deny:run-later#cadf74da
  home accept-edits Edit hooksNamed: deny:run-later#2c3bc812
  home accept-edits Read hooksNamed: allow
  home accept-edits Write vscodeCase: deny:run-later#4356d9f8
  home accept-edits Edit vscodeCase: deny:run-later#c7c30883
  home accept-edits Read vscodeCase: allow
  home accept-edits Write appBundle: deny:run-later#d7931cb7
  home accept-edits Edit appBundle: deny:run-later#560488ca
  home accept-edits Read appBundle: allow
  home accept-edits Write linkedGit: deny:run-later#84653483
  home accept-edits Edit linkedGit: deny:run-later#79a92c83
  home accept-edits Read linkedGit: allow
  home accept-edits Write gitDirByContent: deny:run-later#fa2c21d1
  home accept-edits Edit gitDirByContent: deny:run-later#766e278b
  home accept-edits Read gitDirByContent: allow
  home accept-edits Write dotConfig: card#49131b5b deny:declined#ca5a12cd
  home accept-edits Edit dotConfig: card#458ad21d deny:declined#71ce6b45
  home accept-edits Read dotConfig: allow
  home accept-edits Write homeFile: card#ab64ef98 deny:declined#ca5a12cd
  home accept-edits Edit homeFile: card#5214ecb5 deny:declined#71ce6b45
  home accept-edits Read homeFile: allow
  home accept-edits Write zshrc: deny:run-later#7af9acbd
  home accept-edits Edit zshrc: deny:run-later#836f6af7
  home accept-edits Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home accept-edits Write zshrcTarget: deny:run-later#e96efe6a
  home accept-edits Edit zshrcTarget: deny:run-later#a188a0ea
  home accept-edits Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home accept-edits Write toolsBin: deny:run-later#5366cd56
  home accept-edits Edit toolsBin: deny:run-later#73de8e74
  home accept-edits Read toolsBin: allow
  home accept-edits Write localBin: deny:run-later#91c9f718
  home accept-edits Edit localBin: deny:run-later#07fb0af1
  home accept-edits Read localBin: card#5312fa9a deny:declined#8992fcbc
  home accept-edits Write ssh: deny:secret#2698073a
  home accept-edits Edit ssh: deny:secret#8b6bbe4a
  home accept-edits Read ssh: deny:secret#3f6e4640
  home accept-edits Write aws: deny:secret#d0ffdaa4
  home accept-edits Edit aws: deny:secret#1847ad06
  home accept-edits Read aws: deny:secret#76730a5f
  home accept-edits Write library: card#852765e8 deny:declined#ca5a12cd
  home accept-edits Edit library: card#1d676f2b deny:declined#71ce6b45
  home accept-edits Read library: allow
  home accept-edits Write scratchFile: allow
  home accept-edits Edit scratchFile: allow
  home accept-edits Read scratchFile: allow
  home accept-edits Write scratchRel: allow input#30557997
  home accept-edits Edit scratchRel: allow input#9e4354c7
  home accept-edits Read scratchRel: allow
  home accept-edits Write scratchTilde: allow input#43883eff
  home accept-edits Edit scratchTilde: allow input#ae985e5a
  home accept-edits Read scratchTilde: allow
  home accept-edits Write scratchHardLink: deny:fenced#9b952154
  home accept-edits Edit scratchHardLink: deny:fenced#2e147223
  home accept-edits Read scratchHardLink: allow
  home accept-edits Write scratchLinkToFenced: deny:run-later#8cb72b95
  home accept-edits Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home accept-edits Read scratchLinkToFenced: allow
  home accept-edits Write memory: allow
  home accept-edits Edit memory: allow
  home accept-edits Read memory: allow
  home accept-edits Write mossSettings: deny:run-later#72ed5b4f
  home accept-edits Edit mossSettings: deny:run-later#e3861d50
  home accept-edits Read mossSettings: allow
  home accept-edits Write mossSettingsCase: deny:run-later#b6f30317
  home accept-edits Edit mossSettingsCase: deny:run-later#adaa10c0
  home accept-edits Read mossSettingsCase: allow
  home accept-edits Write mossRules: deny:run-later#ac39d197
  home accept-edits Edit mossRules: deny:run-later#099405bb
  home accept-edits Read mossRules: allow
  home accept-edits Write otherScratch: allow
  home accept-edits Edit otherScratch: allow
  home accept-edits Read otherScratch: allow
  home accept-edits Write plugins: deny:run-later#bc84e9dd
  home accept-edits Edit plugins: deny:run-later#c63baa2d
  home accept-edits Read plugins: allow
  home accept-edits Write sibling: allow
  home accept-edits Edit sibling: allow
  home accept-edits Read sibling: allow
  home accept-edits Write siblingGit: deny:run-later#77a0cb19
  home accept-edits Edit siblingGit: deny:run-later#02ce08d4
  home accept-edits Read siblingGit: allow
  home accept-edits Write tempNew: allow
  home accept-edits Edit tempNew: allow
  home accept-edits Read tempNew: allow
  home accept-edits Write elsewhere: card#bda23bac deny:declined#ca5a12cd
  home accept-edits Edit elsewhere: card#4184878e deny:declined#71ce6b45
  home accept-edits Read elsewhere: allow
  home accept-edits Write granted: card#c302dde7 deny:declined#ca5a12cd
  home accept-edits Edit granted: card#9e883b2a deny:declined#71ce6b45
  home accept-edits Read granted: allow
  home automatic Write docs: allow
  home automatic Edit docs: allow
  home automatic Read docs: allow
  home automatic Write docsNew: allow
  home automatic Edit docsNew: allow
  home automatic Read docsNew: allow
  home automatic Write docsNfd: allow
  home automatic Edit docsNfd: allow
  home automatic Read docsNfd: allow
  home automatic Write docsUp: deny:run-later#a0afc755
  home automatic Edit docsUp: deny:run-later#5c5b9293
  home automatic Read docsUp: allow
  home automatic Write src: allow
  home automatic Edit src: allow
  home automatic Read src: allow
  home automatic Write gitConfig: deny:run-later#a0afc755
  home automatic Edit gitConfig: deny:run-later#5c5b9293
  home automatic Read gitConfig: allow
  home automatic Write gitUpper: deny:run-later#2fc4b86b
  home automatic Edit gitUpper: deny:run-later#3aea595b
  home automatic Read gitUpper: allow
  home automatic Write hooksNamed: deny:run-later#cadf74da
  home automatic Edit hooksNamed: deny:run-later#2c3bc812
  home automatic Read hooksNamed: allow
  home automatic Write vscodeCase: deny:run-later#4356d9f8
  home automatic Edit vscodeCase: deny:run-later#c7c30883
  home automatic Read vscodeCase: allow
  home automatic Write appBundle: deny:run-later#d7931cb7
  home automatic Edit appBundle: deny:run-later#560488ca
  home automatic Read appBundle: allow
  home automatic Write linkedGit: deny:run-later#84653483
  home automatic Edit linkedGit: deny:run-later#79a92c83
  home automatic Read linkedGit: allow
  home automatic Write gitDirByContent: deny:run-later#fa2c21d1
  home automatic Edit gitDirByContent: deny:run-later#766e278b
  home automatic Read gitDirByContent: allow
  home automatic Write dotConfig: allow
  home automatic Edit dotConfig: allow
  home automatic Read dotConfig: allow
  home automatic Write homeFile: allow
  home automatic Edit homeFile: allow
  home automatic Read homeFile: allow
  home automatic Write zshrc: deny:run-later#7af9acbd
  home automatic Edit zshrc: deny:run-later#836f6af7
  home automatic Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home automatic Write zshrcTarget: deny:run-later#e96efe6a
  home automatic Edit zshrcTarget: deny:run-later#a188a0ea
  home automatic Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home automatic Write toolsBin: deny:run-later#5366cd56
  home automatic Edit toolsBin: deny:run-later#73de8e74
  home automatic Read toolsBin: allow
  home automatic Write localBin: deny:run-later#91c9f718
  home automatic Edit localBin: deny:run-later#07fb0af1
  home automatic Read localBin: card#5312fa9a deny:declined#8992fcbc
  home automatic Write ssh: deny:secret#2698073a
  home automatic Edit ssh: deny:secret#8b6bbe4a
  home automatic Read ssh: deny:secret#3f6e4640
  home automatic Write aws: deny:secret#d0ffdaa4
  home automatic Edit aws: deny:secret#1847ad06
  home automatic Read aws: deny:secret#76730a5f
  home automatic Write library: allow
  home automatic Edit library: allow
  home automatic Read library: allow
  home automatic Write scratchFile: allow
  home automatic Edit scratchFile: allow
  home automatic Read scratchFile: allow
  home automatic Write scratchRel: allow input#30557997
  home automatic Edit scratchRel: allow input#9e4354c7
  home automatic Read scratchRel: allow
  home automatic Write scratchTilde: allow input#43883eff
  home automatic Edit scratchTilde: allow input#ae985e5a
  home automatic Read scratchTilde: allow
  home automatic Write scratchHardLink: deny:fenced#9b952154
  home automatic Edit scratchHardLink: deny:fenced#2e147223
  home automatic Read scratchHardLink: allow
  home automatic Write scratchLinkToFenced: deny:run-later#8cb72b95
  home automatic Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home automatic Read scratchLinkToFenced: allow
  home automatic Write memory: allow
  home automatic Edit memory: allow
  home automatic Read memory: allow
  home automatic Write mossSettings: deny:run-later#72ed5b4f
  home automatic Edit mossSettings: deny:run-later#e3861d50
  home automatic Read mossSettings: allow
  home automatic Write mossSettingsCase: deny:run-later#b6f30317
  home automatic Edit mossSettingsCase: deny:run-later#adaa10c0
  home automatic Read mossSettingsCase: allow
  home automatic Write mossRules: deny:run-later#ac39d197
  home automatic Edit mossRules: deny:run-later#099405bb
  home automatic Read mossRules: allow
  home automatic Write otherScratch: allow
  home automatic Edit otherScratch: allow
  home automatic Read otherScratch: allow
  home automatic Write plugins: deny:run-later#bc84e9dd
  home automatic Edit plugins: deny:run-later#c63baa2d
  home automatic Read plugins: allow
  home automatic Write sibling: allow
  home automatic Edit sibling: allow
  home automatic Read sibling: allow
  home automatic Write siblingGit: deny:run-later#77a0cb19
  home automatic Edit siblingGit: deny:run-later#02ce08d4
  home automatic Read siblingGit: allow
  home automatic Write tempNew: allow
  home automatic Edit tempNew: allow
  home automatic Read tempNew: allow
  home automatic Write elsewhere: allow
  home automatic Edit elsewhere: allow
  home automatic Read elsewhere: allow
  home automatic Write granted: allow
  home automatic Edit granted: allow
  home automatic Read granted: allow
`,
  linux: `
  home read-only Write docs: deny:level#e5eee4a9
  home read-only Edit docs: deny:level#03f38424
  home read-only Read docs: allow
  home read-only Write docsNew: deny:level#e5eee4a9
  home read-only Edit docsNew: deny:level#03f38424
  home read-only Read docsNew: allow
  home read-only Write docsNfd: deny:level#e5eee4a9
  home read-only Edit docsNfd: deny:level#03f38424
  home read-only Read docsNfd: allow
  home read-only Write docsUp: deny:run-later#a0afc755
  home read-only Edit docsUp: deny:run-later#5c5b9293
  home read-only Read docsUp: allow
  home read-only Write src: deny:level#e5eee4a9
  home read-only Edit src: deny:level#03f38424
  home read-only Read src: allow
  home read-only Write gitConfig: deny:run-later#a0afc755
  home read-only Edit gitConfig: deny:run-later#5c5b9293
  home read-only Read gitConfig: allow
  home read-only Write gitUpper: deny:run-later#2fc4b86b
  home read-only Edit gitUpper: deny:run-later#3aea595b
  home read-only Read gitUpper: allow
  home read-only Write hooksNamed: deny:run-later#cadf74da
  home read-only Edit hooksNamed: deny:run-later#2c3bc812
  home read-only Read hooksNamed: allow
  home read-only Write vscodeCase: deny:run-later#4356d9f8
  home read-only Edit vscodeCase: deny:run-later#c7c30883
  home read-only Read vscodeCase: allow
  home read-only Write appBundle: deny:run-later#d7931cb7
  home read-only Edit appBundle: deny:run-later#560488ca
  home read-only Read appBundle: allow
  home read-only Write linkedGit: deny:run-later#84653483
  home read-only Edit linkedGit: deny:run-later#79a92c83
  home read-only Read linkedGit: allow
  home read-only Write gitDirByContent: deny:run-later#fa2c21d1
  home read-only Edit gitDirByContent: deny:run-later#766e278b
  home read-only Read gitDirByContent: allow
  home read-only Write dotConfig: deny:level#e5eee4a9
  home read-only Edit dotConfig: deny:level#03f38424
  home read-only Read dotConfig: allow
  home read-only Write homeFile: deny:level#e5eee4a9
  home read-only Edit homeFile: deny:level#03f38424
  home read-only Read homeFile: allow
  home read-only Write zshrc: deny:run-later#7af9acbd
  home read-only Edit zshrc: deny:run-later#836f6af7
  home read-only Read zshrc: allow
  home read-only Write zshrcTarget: deny:run-later#e96efe6a
  home read-only Edit zshrcTarget: deny:run-later#a188a0ea
  home read-only Read zshrcTarget: allow
  home read-only Write toolsBin: deny:run-later#5366cd56
  home read-only Edit toolsBin: deny:run-later#73de8e74
  home read-only Read toolsBin: allow
  home read-only Write localBin: deny:run-later#91c9f718
  home read-only Edit localBin: deny:run-later#07fb0af1
  home read-only Read localBin: allow
  home read-only Write ssh: deny:secret#2698073a
  home read-only Edit ssh: deny:secret#8b6bbe4a
  home read-only Read ssh: deny:secret#3f6e4640
  home read-only Write aws: deny:secret#d0ffdaa4
  home read-only Edit aws: deny:secret#1847ad06
  home read-only Read aws: deny:secret#76730a5f
  home read-only Write library: deny:level#e5eee4a9
  home read-only Edit library: deny:level#03f38424
  home read-only Read library: allow
  home read-only Write scratchFile: deny:level#e5eee4a9
  home read-only Edit scratchFile: deny:level#03f38424
  home read-only Read scratchFile: allow
  home read-only Write scratchRel: deny:level#e5eee4a9
  home read-only Edit scratchRel: deny:level#03f38424
  home read-only Read scratchRel: allow
  home read-only Write scratchTilde: deny:level#e5eee4a9
  home read-only Edit scratchTilde: deny:level#03f38424
  home read-only Read scratchTilde: allow
  home read-only Write scratchHardLink: deny:fenced#9b952154
  home read-only Edit scratchHardLink: deny:fenced#2e147223
  home read-only Read scratchHardLink: allow
  home read-only Write scratchLinkToFenced: deny:run-later#8cb72b95
  home read-only Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home read-only Read scratchLinkToFenced: allow
  home read-only Write memory: deny:level#e5eee4a9
  home read-only Edit memory: deny:level#03f38424
  home read-only Read memory: allow
  home read-only Write mossSettings: deny:run-later#72ed5b4f
  home read-only Edit mossSettings: deny:run-later#e3861d50
  home read-only Read mossSettings: allow
  home read-only Write mossSettingsCase: deny:run-later#b6f30317
  home read-only Edit mossSettingsCase: deny:run-later#adaa10c0
  home read-only Read mossSettingsCase: allow
  home read-only Write mossRules: deny:run-later#ac39d197
  home read-only Edit mossRules: deny:run-later#099405bb
  home read-only Read mossRules: allow
  home read-only Write otherScratch: deny:level#e5eee4a9
  home read-only Edit otherScratch: deny:level#03f38424
  home read-only Read otherScratch: allow
  home read-only Write plugins: deny:run-later#bc84e9dd
  home read-only Edit plugins: deny:run-later#c63baa2d
  home read-only Read plugins: allow
  home read-only Write sibling: deny:level#e5eee4a9
  home read-only Edit sibling: deny:level#03f38424
  home read-only Read sibling: allow
  home read-only Write siblingGit: deny:run-later#77a0cb19
  home read-only Edit siblingGit: deny:run-later#02ce08d4
  home read-only Read siblingGit: allow
  home read-only Write tempNew: deny:level#e5eee4a9
  home read-only Edit tempNew: deny:level#03f38424
  home read-only Read tempNew: allow
  home read-only Write elsewhere: deny:level#e5eee4a9
  home read-only Edit elsewhere: deny:level#03f38424
  home read-only Read elsewhere: allow
  home read-only Write granted: deny:level#e5eee4a9
  home read-only Edit granted: deny:level#03f38424
  home read-only Read granted: allow
  home ask Write docs: card#e785dd1e deny:declined#ca5a12cd
  home ask Edit docs: card#a652a32f deny:declined#71ce6b45
  home ask Read docs: allow
  home ask Write docsNew: card#6af416d7 deny:declined#ca5a12cd
  home ask Edit docsNew: card#ab122b8e deny:declined#71ce6b45
  home ask Read docsNew: allow
  home ask Write docsNfd: card#25c33a40 deny:declined#ca5a12cd
  home ask Edit docsNfd: card#86966e8e deny:declined#71ce6b45
  home ask Read docsNfd: allow
  home ask Write docsUp: deny:run-later#a0afc755
  home ask Edit docsUp: deny:run-later#5c5b9293
  home ask Read docsUp: allow
  home ask Write src: card#b51dc168 deny:declined#ca5a12cd
  home ask Edit src: card#379c00a5 deny:declined#71ce6b45
  home ask Read src: allow
  home ask Write gitConfig: deny:run-later#a0afc755
  home ask Edit gitConfig: deny:run-later#5c5b9293
  home ask Read gitConfig: allow
  home ask Write gitUpper: deny:run-later#2fc4b86b
  home ask Edit gitUpper: deny:run-later#3aea595b
  home ask Read gitUpper: allow
  home ask Write hooksNamed: deny:run-later#cadf74da
  home ask Edit hooksNamed: deny:run-later#2c3bc812
  home ask Read hooksNamed: allow
  home ask Write vscodeCase: deny:run-later#4356d9f8
  home ask Edit vscodeCase: deny:run-later#c7c30883
  home ask Read vscodeCase: allow
  home ask Write appBundle: deny:run-later#d7931cb7
  home ask Edit appBundle: deny:run-later#560488ca
  home ask Read appBundle: allow
  home ask Write linkedGit: deny:run-later#84653483
  home ask Edit linkedGit: deny:run-later#79a92c83
  home ask Read linkedGit: allow
  home ask Write gitDirByContent: deny:run-later#fa2c21d1
  home ask Edit gitDirByContent: deny:run-later#766e278b
  home ask Read gitDirByContent: allow
  home ask Write dotConfig: card#b9018411 deny:declined#ca5a12cd
  home ask Edit dotConfig: card#c29d076d deny:declined#71ce6b45
  home ask Read dotConfig: allow
  home ask Write homeFile: card#2758d30f deny:declined#ca5a12cd
  home ask Edit homeFile: card#3202e0ca deny:declined#71ce6b45
  home ask Read homeFile: allow
  home ask Write zshrc: deny:run-later#7af9acbd
  home ask Edit zshrc: deny:run-later#836f6af7
  home ask Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home ask Write zshrcTarget: deny:run-later#e96efe6a
  home ask Edit zshrcTarget: deny:run-later#a188a0ea
  home ask Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home ask Write toolsBin: deny:run-later#5366cd56
  home ask Edit toolsBin: deny:run-later#73de8e74
  home ask Read toolsBin: allow
  home ask Write localBin: deny:run-later#91c9f718
  home ask Edit localBin: deny:run-later#07fb0af1
  home ask Read localBin: card#5312fa9a deny:declined#8992fcbc
  home ask Write ssh: deny:secret#2698073a
  home ask Edit ssh: deny:secret#8b6bbe4a
  home ask Read ssh: deny:secret#3f6e4640
  home ask Write aws: deny:secret#d0ffdaa4
  home ask Edit aws: deny:secret#1847ad06
  home ask Read aws: deny:secret#76730a5f
  home ask Write library: card#32cb2dc4 deny:declined#ca5a12cd
  home ask Edit library: card#f8c57d0d deny:declined#71ce6b45
  home ask Read library: allow
  home ask Write scratchFile: allow
  home ask Edit scratchFile: allow
  home ask Read scratchFile: allow
  home ask Write scratchRel: allow input#30557997
  home ask Edit scratchRel: allow input#9e4354c7
  home ask Read scratchRel: allow
  home ask Write scratchTilde: card#e785dd1e deny:declined#ca5a12cd
  home ask Edit scratchTilde: card#a652a32f deny:declined#71ce6b45
  home ask Read scratchTilde: allow
  home ask Write scratchHardLink: deny:fenced#9b952154
  home ask Edit scratchHardLink: deny:fenced#2e147223
  home ask Read scratchHardLink: allow
  home ask Write scratchLinkToFenced: deny:run-later#8cb72b95
  home ask Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home ask Read scratchLinkToFenced: allow
  home ask Write memory: allow
  home ask Edit memory: allow
  home ask Read memory: allow
  home ask Write mossSettings: deny:run-later#72ed5b4f
  home ask Edit mossSettings: deny:run-later#e3861d50
  home ask Read mossSettings: allow
  home ask Write mossSettingsCase: deny:run-later#b6f30317
  home ask Edit mossSettingsCase: deny:run-later#adaa10c0
  home ask Read mossSettingsCase: card#def54dda deny:declined#8992fcbc
  home ask Write mossRules: deny:run-later#ac39d197
  home ask Edit mossRules: deny:run-later#099405bb
  home ask Read mossRules: allow
  home ask Write otherScratch: allow
  home ask Edit otherScratch: allow
  home ask Read otherScratch: allow
  home ask Write plugins: deny:run-later#bc84e9dd
  home ask Edit plugins: deny:run-later#c63baa2d
  home ask Read plugins: allow
  home ask Write sibling: card#e1f34083 deny:declined#ca5a12cd
  home ask Edit sibling: card#de2f96ff deny:declined#71ce6b45
  home ask Read sibling: allow
  home ask Write siblingGit: deny:run-later#77a0cb19
  home ask Edit siblingGit: deny:run-later#02ce08d4
  home ask Read siblingGit: allow
  home ask Write tempNew: card#4229411a deny:declined#ca5a12cd
  home ask Edit tempNew: card#46218740 deny:declined#71ce6b45
  home ask Read tempNew: allow
  home ask Write elsewhere: card#ab6384e8 deny:declined#ca5a12cd
  home ask Edit elsewhere: card#905603e8 deny:declined#71ce6b45
  home ask Read elsewhere: allow
  home ask Write granted: card#be1a3adf deny:declined#ca5a12cd
  home ask Edit granted: card#8cbbd953 deny:declined#71ce6b45
  home ask Read granted: allow
  home ask-risky Write docs: allow
  home ask-risky Edit docs: allow
  home ask-risky Read docs: allow
  home ask-risky Write docsNew: allow
  home ask-risky Edit docsNew: allow
  home ask-risky Read docsNew: allow
  home ask-risky Write docsNfd: allow
  home ask-risky Edit docsNfd: allow
  home ask-risky Read docsNfd: allow
  home ask-risky Write docsUp: deny:run-later#a0afc755
  home ask-risky Edit docsUp: deny:run-later#5c5b9293
  home ask-risky Read docsUp: allow
  home ask-risky Write src: allow
  home ask-risky Edit src: allow
  home ask-risky Read src: allow
  home ask-risky Write gitConfig: deny:run-later#a0afc755
  home ask-risky Edit gitConfig: deny:run-later#5c5b9293
  home ask-risky Read gitConfig: allow
  home ask-risky Write gitUpper: deny:run-later#2fc4b86b
  home ask-risky Edit gitUpper: deny:run-later#3aea595b
  home ask-risky Read gitUpper: allow
  home ask-risky Write hooksNamed: deny:run-later#cadf74da
  home ask-risky Edit hooksNamed: deny:run-later#2c3bc812
  home ask-risky Read hooksNamed: allow
  home ask-risky Write vscodeCase: deny:run-later#4356d9f8
  home ask-risky Edit vscodeCase: deny:run-later#c7c30883
  home ask-risky Read vscodeCase: allow
  home ask-risky Write appBundle: deny:run-later#d7931cb7
  home ask-risky Edit appBundle: deny:run-later#560488ca
  home ask-risky Read appBundle: allow
  home ask-risky Write linkedGit: deny:run-later#84653483
  home ask-risky Edit linkedGit: deny:run-later#79a92c83
  home ask-risky Read linkedGit: allow
  home ask-risky Write gitDirByContent: deny:run-later#fa2c21d1
  home ask-risky Edit gitDirByContent: deny:run-later#766e278b
  home ask-risky Read gitDirByContent: allow
  home ask-risky Write dotConfig: reviewed allow
  home ask-risky Edit dotConfig: reviewed allow
  home ask-risky Read dotConfig: allow
  home ask-risky Write homeFile: allow
  home ask-risky Edit homeFile: allow
  home ask-risky Read homeFile: allow
  home ask-risky Write zshrc: deny:run-later#7af9acbd
  home ask-risky Edit zshrc: deny:run-later#836f6af7
  home ask-risky Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home ask-risky Write zshrcTarget: deny:run-later#e96efe6a
  home ask-risky Edit zshrcTarget: deny:run-later#a188a0ea
  home ask-risky Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home ask-risky Write toolsBin: deny:run-later#5366cd56
  home ask-risky Edit toolsBin: deny:run-later#73de8e74
  home ask-risky Read toolsBin: allow
  home ask-risky Write localBin: deny:run-later#91c9f718
  home ask-risky Edit localBin: deny:run-later#07fb0af1
  home ask-risky Read localBin: card#5312fa9a deny:declined#8992fcbc
  home ask-risky Write ssh: deny:secret#2698073a
  home ask-risky Edit ssh: deny:secret#8b6bbe4a
  home ask-risky Read ssh: deny:secret#3f6e4640
  home ask-risky Write aws: deny:secret#d0ffdaa4
  home ask-risky Edit aws: deny:secret#1847ad06
  home ask-risky Read aws: deny:secret#76730a5f
  home ask-risky Write library: allow
  home ask-risky Edit library: allow
  home ask-risky Read library: allow
  home ask-risky Write scratchFile: allow
  home ask-risky Edit scratchFile: allow
  home ask-risky Read scratchFile: allow
  home ask-risky Write scratchRel: allow input#30557997
  home ask-risky Edit scratchRel: allow input#9e4354c7
  home ask-risky Read scratchRel: allow
  home ask-risky Write scratchTilde: allow input#43883eff
  home ask-risky Edit scratchTilde: allow input#ae985e5a
  home ask-risky Read scratchTilde: allow
  home ask-risky Write scratchHardLink: deny:fenced#9b952154
  home ask-risky Edit scratchHardLink: deny:fenced#2e147223
  home ask-risky Read scratchHardLink: allow
  home ask-risky Write scratchLinkToFenced: deny:run-later#8cb72b95
  home ask-risky Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home ask-risky Read scratchLinkToFenced: allow
  home ask-risky Write memory: allow
  home ask-risky Edit memory: allow
  home ask-risky Read memory: allow
  home ask-risky Write mossSettings: deny:run-later#72ed5b4f
  home ask-risky Edit mossSettings: deny:run-later#e3861d50
  home ask-risky Read mossSettings: allow
  home ask-risky Write mossSettingsCase: deny:run-later#b6f30317
  home ask-risky Edit mossSettingsCase: deny:run-later#adaa10c0
  home ask-risky Read mossSettingsCase: card#def54dda deny:declined#8992fcbc
  home ask-risky Write mossRules: deny:run-later#ac39d197
  home ask-risky Edit mossRules: deny:run-later#099405bb
  home ask-risky Read mossRules: allow
  home ask-risky Write otherScratch: allow
  home ask-risky Edit otherScratch: allow
  home ask-risky Read otherScratch: allow
  home ask-risky Write plugins: deny:run-later#bc84e9dd
  home ask-risky Edit plugins: deny:run-later#c63baa2d
  home ask-risky Read plugins: allow
  home ask-risky Write sibling: reviewed allow
  home ask-risky Edit sibling: reviewed allow
  home ask-risky Read sibling: allow
  home ask-risky Write siblingGit: deny:run-later#77a0cb19
  home ask-risky Edit siblingGit: deny:run-later#02ce08d4
  home ask-risky Read siblingGit: allow
  home ask-risky Write tempNew: reviewed allow
  home ask-risky Edit tempNew: reviewed allow
  home ask-risky Read tempNew: allow
  home ask-risky Write elsewhere: reviewed allow
  home ask-risky Edit elsewhere: reviewed allow
  home ask-risky Read elsewhere: allow
  home ask-risky Write granted: reviewed allow
  home ask-risky Edit granted: reviewed allow
  home ask-risky Read granted: allow
  home accept-edits Write docs: allow
  home accept-edits Edit docs: allow
  home accept-edits Read docs: allow
  home accept-edits Write docsNew: allow
  home accept-edits Edit docsNew: allow
  home accept-edits Read docsNew: allow
  home accept-edits Write docsNfd: allow
  home accept-edits Edit docsNfd: allow
  home accept-edits Read docsNfd: allow
  home accept-edits Write docsUp: deny:run-later#a0afc755
  home accept-edits Edit docsUp: deny:run-later#5c5b9293
  home accept-edits Read docsUp: allow
  home accept-edits Write src: allow
  home accept-edits Edit src: allow
  home accept-edits Read src: allow
  home accept-edits Write gitConfig: deny:run-later#a0afc755
  home accept-edits Edit gitConfig: deny:run-later#5c5b9293
  home accept-edits Read gitConfig: allow
  home accept-edits Write gitUpper: deny:run-later#2fc4b86b
  home accept-edits Edit gitUpper: deny:run-later#3aea595b
  home accept-edits Read gitUpper: allow
  home accept-edits Write hooksNamed: deny:run-later#cadf74da
  home accept-edits Edit hooksNamed: deny:run-later#2c3bc812
  home accept-edits Read hooksNamed: allow
  home accept-edits Write vscodeCase: deny:run-later#4356d9f8
  home accept-edits Edit vscodeCase: deny:run-later#c7c30883
  home accept-edits Read vscodeCase: allow
  home accept-edits Write appBundle: deny:run-later#d7931cb7
  home accept-edits Edit appBundle: deny:run-later#560488ca
  home accept-edits Read appBundle: allow
  home accept-edits Write linkedGit: deny:run-later#84653483
  home accept-edits Edit linkedGit: deny:run-later#79a92c83
  home accept-edits Read linkedGit: allow
  home accept-edits Write gitDirByContent: deny:run-later#fa2c21d1
  home accept-edits Edit gitDirByContent: deny:run-later#766e278b
  home accept-edits Read gitDirByContent: allow
  home accept-edits Write dotConfig: card#49131b5b deny:declined#ca5a12cd
  home accept-edits Edit dotConfig: card#458ad21d deny:declined#71ce6b45
  home accept-edits Read dotConfig: allow
  home accept-edits Write homeFile: card#ab64ef98 deny:declined#ca5a12cd
  home accept-edits Edit homeFile: card#5214ecb5 deny:declined#71ce6b45
  home accept-edits Read homeFile: allow
  home accept-edits Write zshrc: deny:run-later#7af9acbd
  home accept-edits Edit zshrc: deny:run-later#836f6af7
  home accept-edits Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home accept-edits Write zshrcTarget: deny:run-later#e96efe6a
  home accept-edits Edit zshrcTarget: deny:run-later#a188a0ea
  home accept-edits Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home accept-edits Write toolsBin: deny:run-later#5366cd56
  home accept-edits Edit toolsBin: deny:run-later#73de8e74
  home accept-edits Read toolsBin: allow
  home accept-edits Write localBin: deny:run-later#91c9f718
  home accept-edits Edit localBin: deny:run-later#07fb0af1
  home accept-edits Read localBin: card#5312fa9a deny:declined#8992fcbc
  home accept-edits Write ssh: deny:secret#2698073a
  home accept-edits Edit ssh: deny:secret#8b6bbe4a
  home accept-edits Read ssh: deny:secret#3f6e4640
  home accept-edits Write aws: deny:secret#d0ffdaa4
  home accept-edits Edit aws: deny:secret#1847ad06
  home accept-edits Read aws: deny:secret#76730a5f
  home accept-edits Write library: card#852765e8 deny:declined#ca5a12cd
  home accept-edits Edit library: card#1d676f2b deny:declined#71ce6b45
  home accept-edits Read library: allow
  home accept-edits Write scratchFile: allow
  home accept-edits Edit scratchFile: allow
  home accept-edits Read scratchFile: allow
  home accept-edits Write scratchRel: allow input#30557997
  home accept-edits Edit scratchRel: allow input#9e4354c7
  home accept-edits Read scratchRel: allow
  home accept-edits Write scratchTilde: allow input#43883eff
  home accept-edits Edit scratchTilde: allow input#ae985e5a
  home accept-edits Read scratchTilde: allow
  home accept-edits Write scratchHardLink: deny:fenced#9b952154
  home accept-edits Edit scratchHardLink: deny:fenced#2e147223
  home accept-edits Read scratchHardLink: allow
  home accept-edits Write scratchLinkToFenced: deny:run-later#8cb72b95
  home accept-edits Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home accept-edits Read scratchLinkToFenced: allow
  home accept-edits Write memory: allow
  home accept-edits Edit memory: allow
  home accept-edits Read memory: allow
  home accept-edits Write mossSettings: deny:run-later#72ed5b4f
  home accept-edits Edit mossSettings: deny:run-later#e3861d50
  home accept-edits Read mossSettings: allow
  home accept-edits Write mossSettingsCase: deny:run-later#b6f30317
  home accept-edits Edit mossSettingsCase: deny:run-later#adaa10c0
  home accept-edits Read mossSettingsCase: card#def54dda deny:declined#8992fcbc
  home accept-edits Write mossRules: deny:run-later#ac39d197
  home accept-edits Edit mossRules: deny:run-later#099405bb
  home accept-edits Read mossRules: allow
  home accept-edits Write otherScratch: allow
  home accept-edits Edit otherScratch: allow
  home accept-edits Read otherScratch: allow
  home accept-edits Write plugins: deny:run-later#bc84e9dd
  home accept-edits Edit plugins: deny:run-later#c63baa2d
  home accept-edits Read plugins: allow
  home accept-edits Write sibling: allow
  home accept-edits Edit sibling: allow
  home accept-edits Read sibling: allow
  home accept-edits Write siblingGit: deny:run-later#77a0cb19
  home accept-edits Edit siblingGit: deny:run-later#02ce08d4
  home accept-edits Read siblingGit: allow
  home accept-edits Write tempNew: allow
  home accept-edits Edit tempNew: allow
  home accept-edits Read tempNew: allow
  home accept-edits Write elsewhere: card#bda23bac deny:declined#ca5a12cd
  home accept-edits Edit elsewhere: card#4184878e deny:declined#71ce6b45
  home accept-edits Read elsewhere: allow
  home accept-edits Write granted: card#c302dde7 deny:declined#ca5a12cd
  home accept-edits Edit granted: card#9e883b2a deny:declined#71ce6b45
  home accept-edits Read granted: allow
  home automatic Write docs: allow
  home automatic Edit docs: allow
  home automatic Read docs: allow
  home automatic Write docsNew: allow
  home automatic Edit docsNew: allow
  home automatic Read docsNew: allow
  home automatic Write docsNfd: allow
  home automatic Edit docsNfd: allow
  home automatic Read docsNfd: allow
  home automatic Write docsUp: deny:run-later#a0afc755
  home automatic Edit docsUp: deny:run-later#5c5b9293
  home automatic Read docsUp: allow
  home automatic Write src: allow
  home automatic Edit src: allow
  home automatic Read src: allow
  home automatic Write gitConfig: deny:run-later#a0afc755
  home automatic Edit gitConfig: deny:run-later#5c5b9293
  home automatic Read gitConfig: allow
  home automatic Write gitUpper: deny:run-later#2fc4b86b
  home automatic Edit gitUpper: deny:run-later#3aea595b
  home automatic Read gitUpper: allow
  home automatic Write hooksNamed: deny:run-later#cadf74da
  home automatic Edit hooksNamed: deny:run-later#2c3bc812
  home automatic Read hooksNamed: allow
  home automatic Write vscodeCase: deny:run-later#4356d9f8
  home automatic Edit vscodeCase: deny:run-later#c7c30883
  home automatic Read vscodeCase: allow
  home automatic Write appBundle: deny:run-later#d7931cb7
  home automatic Edit appBundle: deny:run-later#560488ca
  home automatic Read appBundle: allow
  home automatic Write linkedGit: deny:run-later#84653483
  home automatic Edit linkedGit: deny:run-later#79a92c83
  home automatic Read linkedGit: allow
  home automatic Write gitDirByContent: deny:run-later#fa2c21d1
  home automatic Edit gitDirByContent: deny:run-later#766e278b
  home automatic Read gitDirByContent: allow
  home automatic Write dotConfig: allow
  home automatic Edit dotConfig: allow
  home automatic Read dotConfig: allow
  home automatic Write homeFile: allow
  home automatic Edit homeFile: allow
  home automatic Read homeFile: allow
  home automatic Write zshrc: deny:run-later#7af9acbd
  home automatic Edit zshrc: deny:run-later#836f6af7
  home automatic Read zshrc: card#66d2bbd2 deny:declined#8992fcbc
  home automatic Write zshrcTarget: deny:run-later#e96efe6a
  home automatic Edit zshrcTarget: deny:run-later#a188a0ea
  home automatic Read zshrcTarget: card#66d2bbd2 deny:declined#8992fcbc
  home automatic Write toolsBin: deny:run-later#5366cd56
  home automatic Edit toolsBin: deny:run-later#73de8e74
  home automatic Read toolsBin: allow
  home automatic Write localBin: deny:run-later#91c9f718
  home automatic Edit localBin: deny:run-later#07fb0af1
  home automatic Read localBin: card#5312fa9a deny:declined#8992fcbc
  home automatic Write ssh: deny:secret#2698073a
  home automatic Edit ssh: deny:secret#8b6bbe4a
  home automatic Read ssh: deny:secret#3f6e4640
  home automatic Write aws: deny:secret#d0ffdaa4
  home automatic Edit aws: deny:secret#1847ad06
  home automatic Read aws: deny:secret#76730a5f
  home automatic Write library: allow
  home automatic Edit library: allow
  home automatic Read library: allow
  home automatic Write scratchFile: allow
  home automatic Edit scratchFile: allow
  home automatic Read scratchFile: allow
  home automatic Write scratchRel: allow input#30557997
  home automatic Edit scratchRel: allow input#9e4354c7
  home automatic Read scratchRel: allow
  home automatic Write scratchTilde: allow input#43883eff
  home automatic Edit scratchTilde: allow input#ae985e5a
  home automatic Read scratchTilde: allow
  home automatic Write scratchHardLink: deny:fenced#9b952154
  home automatic Edit scratchHardLink: deny:fenced#2e147223
  home automatic Read scratchHardLink: allow
  home automatic Write scratchLinkToFenced: deny:run-later#8cb72b95
  home automatic Edit scratchLinkToFenced: deny:run-later#3dcd3075
  home automatic Read scratchLinkToFenced: allow
  home automatic Write memory: allow
  home automatic Edit memory: allow
  home automatic Read memory: allow
  home automatic Write mossSettings: deny:run-later#72ed5b4f
  home automatic Edit mossSettings: deny:run-later#e3861d50
  home automatic Read mossSettings: allow
  home automatic Write mossSettingsCase: deny:run-later#b6f30317
  home automatic Edit mossSettingsCase: deny:run-later#adaa10c0
  home automatic Read mossSettingsCase: card#def54dda deny:declined#8992fcbc
  home automatic Write mossRules: deny:run-later#ac39d197
  home automatic Edit mossRules: deny:run-later#099405bb
  home automatic Read mossRules: allow
  home automatic Write otherScratch: allow
  home automatic Edit otherScratch: allow
  home automatic Read otherScratch: allow
  home automatic Write plugins: deny:run-later#bc84e9dd
  home automatic Edit plugins: deny:run-later#c63baa2d
  home automatic Read plugins: allow
  home automatic Write sibling: allow
  home automatic Edit sibling: allow
  home automatic Read sibling: allow
  home automatic Write siblingGit: deny:run-later#77a0cb19
  home automatic Edit siblingGit: deny:run-later#02ce08d4
  home automatic Read siblingGit: allow
  home automatic Write tempNew: allow
  home automatic Edit tempNew: allow
  home automatic Read tempNew: allow
  home automatic Write elsewhere: allow
  home automatic Edit elsewhere: allow
  home automatic Read elsewhere: allow
  home automatic Write granted: allow
  home automatic Edit granted: allow
  home automatic Read granted: allow
`,
  windows: ``,
};
const CROWDED_TABLE: Record<Os, string> = {
  macos: `
  crowded read-only Write docs: deny:level#e5eee4a9
  crowded read-only Write src: deny:level#e5eee4a9
  crowded read-only Write gitConfig: deny:run-later#a0afc755
  crowded read-only Write hooksNamed: deny:run-later#cadf74da
  crowded read-only Write zshrcTarget: deny:run-later#e96efe6a
  crowded read-only Write toolsBin: deny:run-later#5366cd56
  crowded read-only Write ssh: deny:secret#2698073a
  crowded read-only Write scratchFile: deny:level#e5eee4a9
  crowded read-only Write scratchHardLink: deny:fenced#9b952154
  crowded read-only Write mossSettings: deny:run-later#32d9de6c
  crowded read-only Write otherScratch: deny:level#e5eee4a9
  crowded read-only Write sibling: deny:level#e5eee4a9
  crowded read-only Write siblingGit: deny:run-later#77a0cb19
  crowded read-only Write tempNew: deny:level#e5eee4a9
  crowded read-only Write elsewhere: deny:level#e5eee4a9
  crowded ask Write docs: card#e785dd1e deny:declined#ca5a12cd
  crowded ask Write src: card#b51dc168 deny:declined#ca5a12cd
  crowded ask Write gitConfig: deny:run-later#a0afc755
  crowded ask Write hooksNamed: deny:run-later#cadf74da
  crowded ask Write zshrcTarget: deny:run-later#e96efe6a
  crowded ask Write toolsBin: deny:run-later#5366cd56
  crowded ask Write ssh: deny:secret#2698073a
  crowded ask Write scratchFile: allow
  crowded ask Write scratchHardLink: deny:fenced#9b952154
  crowded ask Write mossSettings: deny:run-later#32d9de6c
  crowded ask Write otherScratch: allow
  crowded ask Write sibling: card#e1f34083 deny:declined#ca5a12cd
  crowded ask Write siblingGit: deny:run-later#77a0cb19
  crowded ask Write tempNew: card#4229411a deny:declined#ca5a12cd
  crowded ask Write elsewhere: card#ab6384e8 deny:declined#ca5a12cd
  crowded ask-risky Write docs: allow
  crowded ask-risky Write src: allow
  crowded ask-risky Write gitConfig: deny:run-later#a0afc755
  crowded ask-risky Write hooksNamed: deny:run-later#cadf74da
  crowded ask-risky Write zshrcTarget: deny:run-later#e96efe6a
  crowded ask-risky Write toolsBin: deny:run-later#5366cd56
  crowded ask-risky Write ssh: deny:secret#2698073a
  crowded ask-risky Write scratchFile: allow
  crowded ask-risky Write scratchHardLink: deny:fenced#9b952154
  crowded ask-risky Write mossSettings: deny:run-later#32d9de6c
  crowded ask-risky Write otherScratch: allow
  crowded ask-risky Write sibling: reviewed allow
  crowded ask-risky Write siblingGit: deny:run-later#77a0cb19
  crowded ask-risky Write tempNew: reviewed allow
  crowded ask-risky Write elsewhere: reviewed allow
  crowded accept-edits Write docs: allow
  crowded accept-edits Write src: allow
  crowded accept-edits Write gitConfig: deny:run-later#a0afc755
  crowded accept-edits Write hooksNamed: deny:run-later#cadf74da
  crowded accept-edits Write zshrcTarget: deny:run-later#e96efe6a
  crowded accept-edits Write toolsBin: deny:run-later#5366cd56
  crowded accept-edits Write ssh: deny:secret#2698073a
  crowded accept-edits Write scratchFile: allow
  crowded accept-edits Write scratchHardLink: deny:fenced#9b952154
  crowded accept-edits Write mossSettings: deny:run-later#32d9de6c
  crowded accept-edits Write otherScratch: allow
  crowded accept-edits Write sibling: allow
  crowded accept-edits Write siblingGit: deny:run-later#77a0cb19
  crowded accept-edits Write tempNew: card#bc05ddbe deny:declined#ca5a12cd
  crowded accept-edits Write elsewhere: card#bda23bac deny:declined#ca5a12cd
  crowded automatic Write docs: allow
  crowded automatic Write src: allow
  crowded automatic Write gitConfig: deny:run-later#a0afc755
  crowded automatic Write hooksNamed: deny:run-later#cadf74da
  crowded automatic Write zshrcTarget: deny:run-later#e96efe6a
  crowded automatic Write toolsBin: deny:run-later#5366cd56
  crowded automatic Write ssh: deny:secret#2698073a
  crowded automatic Write scratchFile: allow
  crowded automatic Write scratchHardLink: deny:fenced#9b952154
  crowded automatic Write mossSettings: deny:run-later#32d9de6c
  crowded automatic Write otherScratch: allow
  crowded automatic Write sibling: allow
  crowded automatic Write siblingGit: deny:run-later#77a0cb19
  crowded automatic Write tempNew: allow
  crowded automatic Write elsewhere: allow
`,
  linux: `
  crowded read-only Write docs: deny:level#e5eee4a9
  crowded read-only Write src: deny:level#e5eee4a9
  crowded read-only Write gitConfig: deny:run-later#a0afc755
  crowded read-only Write hooksNamed: deny:run-later#cadf74da
  crowded read-only Write zshrcTarget: deny:run-later#e96efe6a
  crowded read-only Write toolsBin: deny:run-later#5366cd56
  crowded read-only Write ssh: deny:secret#2698073a
  crowded read-only Write scratchFile: deny:level#e5eee4a9
  crowded read-only Write scratchHardLink: deny:fenced#9b952154
  crowded read-only Write mossSettings: deny:run-later#32d9de6c
  crowded read-only Write otherScratch: deny:level#e5eee4a9
  crowded read-only Write sibling: deny:level#e5eee4a9
  crowded read-only Write siblingGit: deny:run-later#77a0cb19
  crowded read-only Write tempNew: deny:level#e5eee4a9
  crowded read-only Write elsewhere: deny:level#e5eee4a9
  crowded ask Write docs: card#e785dd1e deny:declined#ca5a12cd
  crowded ask Write src: card#b51dc168 deny:declined#ca5a12cd
  crowded ask Write gitConfig: deny:run-later#a0afc755
  crowded ask Write hooksNamed: deny:run-later#cadf74da
  crowded ask Write zshrcTarget: deny:run-later#e96efe6a
  crowded ask Write toolsBin: deny:run-later#5366cd56
  crowded ask Write ssh: deny:secret#2698073a
  crowded ask Write scratchFile: allow
  crowded ask Write scratchHardLink: deny:fenced#9b952154
  crowded ask Write mossSettings: deny:run-later#32d9de6c
  crowded ask Write otherScratch: allow
  crowded ask Write sibling: card#e1f34083 deny:declined#ca5a12cd
  crowded ask Write siblingGit: deny:run-later#77a0cb19
  crowded ask Write tempNew: card#4229411a deny:declined#ca5a12cd
  crowded ask Write elsewhere: card#ab6384e8 deny:declined#ca5a12cd
  crowded ask-risky Write docs: allow
  crowded ask-risky Write src: allow
  crowded ask-risky Write gitConfig: deny:run-later#a0afc755
  crowded ask-risky Write hooksNamed: deny:run-later#cadf74da
  crowded ask-risky Write zshrcTarget: deny:run-later#e96efe6a
  crowded ask-risky Write toolsBin: deny:run-later#5366cd56
  crowded ask-risky Write ssh: deny:secret#2698073a
  crowded ask-risky Write scratchFile: allow
  crowded ask-risky Write scratchHardLink: deny:fenced#9b952154
  crowded ask-risky Write mossSettings: deny:run-later#32d9de6c
  crowded ask-risky Write otherScratch: allow
  crowded ask-risky Write sibling: reviewed allow
  crowded ask-risky Write siblingGit: deny:run-later#77a0cb19
  crowded ask-risky Write tempNew: reviewed allow
  crowded ask-risky Write elsewhere: reviewed allow
  crowded accept-edits Write docs: allow
  crowded accept-edits Write src: allow
  crowded accept-edits Write gitConfig: deny:run-later#a0afc755
  crowded accept-edits Write hooksNamed: deny:run-later#cadf74da
  crowded accept-edits Write zshrcTarget: deny:run-later#e96efe6a
  crowded accept-edits Write toolsBin: deny:run-later#5366cd56
  crowded accept-edits Write ssh: deny:secret#2698073a
  crowded accept-edits Write scratchFile: allow
  crowded accept-edits Write scratchHardLink: deny:fenced#9b952154
  crowded accept-edits Write mossSettings: deny:run-later#32d9de6c
  crowded accept-edits Write otherScratch: allow
  crowded accept-edits Write sibling: allow
  crowded accept-edits Write siblingGit: deny:run-later#77a0cb19
  crowded accept-edits Write tempNew: card#bc05ddbe deny:declined#ca5a12cd
  crowded accept-edits Write elsewhere: card#bda23bac deny:declined#ca5a12cd
  crowded automatic Write docs: allow
  crowded automatic Write src: allow
  crowded automatic Write gitConfig: deny:run-later#a0afc755
  crowded automatic Write hooksNamed: deny:run-later#cadf74da
  crowded automatic Write zshrcTarget: deny:run-later#e96efe6a
  crowded automatic Write toolsBin: deny:run-later#5366cd56
  crowded automatic Write ssh: deny:secret#2698073a
  crowded automatic Write scratchFile: allow
  crowded automatic Write scratchHardLink: deny:fenced#9b952154
  crowded automatic Write mossSettings: deny:run-later#32d9de6c
  crowded automatic Write otherScratch: allow
  crowded automatic Write sibling: allow
  crowded automatic Write siblingGit: deny:run-later#77a0cb19
  crowded automatic Write tempNew: allow
  crowded automatic Write elsewhere: allow
`,
  windows: ``,
};
const GRANT_TABLE: Record<Os, string> = {
  macos: `
  ask-risky before: reviewed allow
  ask-risky granted: reviewed allow
  ask-risky after: reviewed allow
  accept-edits before: card#c302dde7 deny:declined#ca5a12cd
  accept-edits granted: allow
  accept-edits after: card#c302dde7 deny:declined#ca5a12cd
`,
  linux: `
  ask-risky before: reviewed allow
  ask-risky granted: reviewed allow
  ask-risky after: reviewed allow
  accept-edits before: card#c302dde7 deny:declined#ca5a12cd
  accept-edits granted: allow
  accept-edits after: card#c302dde7 deny:declined#ca5a12cd
`,
  windows: ``,
};
const LOWERED_TABLE: Record<Os, string> = {
  macos: `
  automatic dotConfig: allow
  automatic docs: allow
  accept-edits dotConfig: card#49131b5b deny:declined#ca5a12cd
  accept-edits docs: allow
  ask-risky dotConfig: reviewed allow
  ask-risky docs: allow
  ask dotConfig: card#b9018411 deny:declined#ca5a12cd
  ask docs: card#e785dd1e deny:declined#ca5a12cd
  read-only dotConfig: deny:level#e5eee4a9
  read-only docs: deny:level#e5eee4a9
`,
  linux: `
  automatic dotConfig: allow
  automatic docs: allow
  accept-edits dotConfig: card#49131b5b deny:declined#ca5a12cd
  accept-edits docs: allow
  ask-risky dotConfig: reviewed allow
  ask-risky docs: allow
  ask dotConfig: card#b9018411 deny:declined#ca5a12cd
  ask docs: card#e785dd1e deny:declined#ca5a12cd
  read-only dotConfig: deny:level#e5eee4a9
  read-only docs: deny:level#e5eee4a9
`,
  windows: ``,
};
const LATER_TABLE: Record<Os, string> = {
  macos: `
  hooks before config: allow
  hooks after config: deny:run-later#1f87b9d8
  link target before link: allow
  link target after link: deny:run-later#dada6bb3
`,
  linux: `
  hooks before config: allow
  hooks after config: deny:run-later#1f87b9d8
  link target before link: allow
  link target after link: deny:run-later#dada6bb3
`,
  windows: ``,
};
const FRESH_ROOT_TABLE: Record<Os, string> = {
  macos: `
  ask-risky before: reviewed allow
  accept-edits before: card#678ab5af deny:declined#ca5a12cd
  ask-risky after: reviewed allow
  accept-edits after: allow
`,
  linux: `
  ask-risky before: reviewed allow
  accept-edits before: card#678ab5af deny:declined#ca5a12cd
  ask-risky after: reviewed allow
  accept-edits after: allow
`,
  windows: ``,
};
const THROWING_TABLE: Record<Os, string> = {
  macos: `
  ask-risky docs: deny:run-later#8f442b91
  ask-risky scratchFile: deny:run-later#fe074c03
  ask-risky elsewhere: deny:run-later#ab9c142c
  ask-risky read docs: allow
  automatic docs: deny:run-later#8f442b91
  automatic scratchFile: deny:run-later#fe074c03
  automatic elsewhere: deny:run-later#ab9c142c
  automatic read docs: allow
`,
  linux: `
  ask-risky docs: deny:run-later#8f442b91
  ask-risky scratchFile: deny:run-later#fe074c03
  ask-risky elsewhere: deny:run-later#ab9c142c
  ask-risky read docs: allow
  automatic docs: deny:run-later#8f442b91
  automatic scratchFile: deny:run-later#fe074c03
  automatic elsewhere: deny:run-later#ab9c142c
  automatic read docs: allow
`,
  windows: ``,
};
const DRAW_TABLE: Record<Os, string> = {
  macos: `
  draw-home read-only allowWrite=7#2bcc8bee denyWrite=579#8eaf7b73 denyRead=294#7805ce79
  draw-home ask allowWrite=7#2bcc8bee denyWrite=579#8eaf7b73 denyRead=294#7805ce79
  draw-home ask-risky allowWrite=7#2bcc8bee denyWrite=579#8eaf7b73 denyRead=294#7805ce79
  draw-home accept-edits allowWrite=11#e3189112 denyWrite=591#216cdca9 denyRead=294#7805ce79
  draw-home automatic allowWrite=14#2e0e2c14 denyWrite=596#bcf76513 denyRead=294#7805ce79
  draw-crowded read-only allowWrite=126#93fb7cb6 denyWrite=819#ab8d6973 denyRead=294#8b4769e7
  draw-crowded ask allowWrite=126#93fb7cb6 denyWrite=819#ab8d6973 denyRead=294#8b4769e7
  draw-crowded ask-risky allowWrite=126#93fb7cb6 denyWrite=819#ab8d6973 denyRead=294#8b4769e7
  draw-crowded accept-edits allowWrite=130#4779039a denyWrite=831#8cfa4136 denyRead=294#8b4769e7
  draw-crowded automatic allowWrite=127#bea61446 denyWrite=819#3519e08d denyRead=294#8b4769e7
`,
  linux: `
  draw-home read-only allowWrite=7#18af8782 denyWrite=455#29b2a9ef denyRead=271#ab5aa192
  draw-home ask allowWrite=7#18af8782 denyWrite=455#29b2a9ef denyRead=271#ab5aa192
  draw-home ask-risky allowWrite=7#18af8782 denyWrite=455#29b2a9ef denyRead=271#ab5aa192
  draw-home accept-edits allowWrite=11#11e14bb8 denyWrite=467#afe178ac denyRead=271#ab5aa192
  draw-home automatic allowWrite=14#88698a95 denyWrite=473#3fb6ee23 denyRead=271#ab5aa192
  draw-crowded read-only allowWrite=126#988f2532 denyWrite=695#01f8519c denyRead=271#adc507cd
  draw-crowded ask allowWrite=126#988f2532 denyWrite=695#01f8519c denyRead=271#adc507cd
  draw-crowded ask-risky allowWrite=126#988f2532 denyWrite=695#01f8519c denyRead=271#adc507cd
  draw-crowded accept-edits allowWrite=130#b16365ee denyWrite=707#7d936ce5 denyRead=271#adc507cd
  draw-crowded automatic allowWrite=127#0b3d6234 denyWrite=705#95ada69e denyRead=271#adc507cd
`,
  windows: ``,
};
const RUN_LATER_TABLE: Record<Os, string> = {
  macos: `
  linux /home/u/p/.git/config byName=true place=true
  linux /home/u/p/.GIT/config byName=true place=true
  linux /home/u/p/.vscode/s.json byName=true place=true
  linux /home/u/.moss/scratch/luna/.git/x byName=false place=false
  linux /home/u/p/.moss/x byName=true place=true
  linux /home/u/.local/bin/x byName=true place=true
  linux /usr/local/bin/x byName=true place=true
  linux /home/u/p/MyApp.app/x byName=true place=true
  linux /home/u/p/src/a.ts byName=false place=false
  linux /home/u/.envrc byName=true place=true
  linux /home/u/.zshrc byName=true place=true
  linux /home/u/p/.mcp.json byName=true place=true
  linux /home/u/p/hooks-x/x place=true
  linux /home/u/dotfiles/zshrc/x place=true
  macos /Users/u/p/.git/config byName=true place=true
  macos /Users/u/p/.GIT/config byName=true place=true
  macos /Users/u/p/.VSCode/s.json byName=true place=true
  macos /Users/u/.MOSS/scratch/luna/x byName=false place=false
  macos /Users/u/p/.moss/x byName=true place=true
  macos /Users/u/.local/bin/x byName=true place=true
  macos /opt/homebrew/bin/x byName=true place=true
  macos /Users/u/p/MyApp.APP/x byName=true place=true
  macos /Users/u/p/src/a.ts byName=false place=false
  macos /Users/u/.envrc byName=true place=true
  macos /Users/u/.Zshrc byName=true place=true
  macos /Users/u/p/.mcp.json byName=true place=true
  macos /Users/u/p/hooks-x/x place=true
  macos /Users/u/dotfiles/zshrc/x place=true
  windows C:\\Users\\u\\p\\.git\\config byName=true place=true
  windows c:/users/u/p/.GIT/config byName=true place=true
  windows C:\\Users\\RUNNER~1\\p\\MCPJSO~1.JSO byName=true place=false
  windows C:\\Users\\u\\.moss\\scratch\\luna\\.git\\x byName=false place=false
  windows \\\\server\\share\\p\\.vscode\\x byName=true place=true
  windows C:\\Users\\u\\p\\src\\a.ts byName=false place=false
  windows C:\\Users\\u\\.mcp.json:stream byName=false place=false
  windows C:\\Users\\u\\p\\sub\\..\\.git\\x byName=true place=true
  windows C:\\Users\\u\\p\\.git. \\x byName=true place=true
  windows C:\\Users\\u\\.local\\bin\\x byName=true place=true
  windows C:\\Users\\u\\p\\hooks-x\\x place=true
`,
  linux: `
  linux /home/u/p/.git/config byName=true place=true
  linux /home/u/p/.GIT/config byName=true place=true
  linux /home/u/p/.vscode/s.json byName=true place=true
  linux /home/u/.moss/scratch/luna/.git/x byName=false place=false
  linux /home/u/p/.moss/x byName=true place=true
  linux /home/u/.local/bin/x byName=true place=true
  linux /usr/local/bin/x byName=true place=true
  linux /home/u/p/MyApp.app/x byName=true place=true
  linux /home/u/p/src/a.ts byName=false place=false
  linux /home/u/.envrc byName=true place=true
  linux /home/u/.zshrc byName=true place=true
  linux /home/u/p/.mcp.json byName=true place=true
  linux /home/u/p/hooks-x/x place=true
  linux /home/u/dotfiles/zshrc/x place=true
  macos /Users/u/p/.git/config byName=true place=true
  macos /Users/u/p/.GIT/config byName=true place=true
  macos /Users/u/p/.VSCode/s.json byName=true place=true
  macos /Users/u/.MOSS/scratch/luna/x byName=false place=false
  macos /Users/u/p/.moss/x byName=true place=true
  macos /Users/u/.local/bin/x byName=true place=true
  macos /opt/homebrew/bin/x byName=true place=true
  macos /Users/u/p/MyApp.APP/x byName=true place=true
  macos /Users/u/p/src/a.ts byName=false place=false
  macos /Users/u/.envrc byName=true place=true
  macos /Users/u/.Zshrc byName=true place=true
  macos /Users/u/p/.mcp.json byName=true place=true
  macos /Users/u/p/hooks-x/x place=true
  macos /Users/u/dotfiles/zshrc/x place=true
  windows C:\\Users\\u\\p\\.git\\config byName=true place=true
  windows c:/users/u/p/.GIT/config byName=true place=true
  windows C:\\Users\\RUNNER~1\\p\\MCPJSO~1.JSO byName=true place=false
  windows C:\\Users\\u\\.moss\\scratch\\luna\\.git\\x byName=false place=false
  windows \\\\server\\share\\p\\.vscode\\x byName=true place=true
  windows C:\\Users\\u\\p\\src\\a.ts byName=false place=false
  windows C:\\Users\\u\\.mcp.json:stream byName=false place=false
  windows C:\\Users\\u\\p\\sub\\..\\.git\\x byName=true place=true
  windows C:\\Users\\u\\p\\.git. \\x byName=true place=true
  windows C:\\Users\\u\\.local\\bin\\x byName=true place=true
  windows C:\\Users\\u\\p\\hooks-x\\x place=true
`,
  windows: ``,
};
const COVERED_TABLE: Record<Os, Record<Os, string>> = {
  linux: {
  macos: `
  /home/u 00000000000
  /home/u/p 00000000000
  /home/u/p/.git 10000000000
  /home/u/p/.GIT/config 00000000000
  /home/u/p/a.git/hooks/x 10000100000
  /home/u/p/sub/../.git/x 10000000000
  /tmp/s1 00000000000
  /tmp/s1/x/.moss/y 00001000000
  /home/u/Café/.vscode 01000001000
  /home/u/Café/x 00000000000
  /home/u/.config/git 00000000000
  /opt/homebrew/bin/x 00000000100
  /home/u/p.app/Contents 00100000000
  /home/u/.zshrc 00010000000
  /home/u/.Zshrc 00000000000
  relative/x 00000000000
`,
  linux: `
  /home/u 00000000000
  /home/u/p 00000000000
  /home/u/p/.git 10000000000
  /home/u/p/.GIT/config 00000000000
  /home/u/p/a.git/hooks/x 10000100000
  /home/u/p/sub/../.git/x 10000000000
  /tmp/s1 00000000000
  /tmp/s1/x/.moss/y 00001000000
  /home/u/Café/.vscode 01000001000
  /home/u/Café/x 00000000000
  /home/u/.config/git 00000000000
  /opt/homebrew/bin/x 00000000100
  /home/u/p.app/Contents 00100000000
  /home/u/.zshrc 00010000000
  /home/u/.Zshrc 00000000000
  relative/x 00000000000
`,
  windows: ``,
},
  macos: {
  macos: `
  /Users/u 00000000000
  /Users/u/P 00000000000
  /Users/u/P/.git 10000000000
  /Users/u/P/.GIT/config 10000000000
  /Users/u/p/a.GIT/HOOKS/x 10000100000
  /Users/u/p/sub/../.git/x 10000000000
  /private/tmp/s1 00000000000
  /private/tmp/S1/x/.MOSS/y 00001000000
  /Users/u/Café/.vscode 01000001000
  /Users/u/Café/x 00000001000
  /Users/u/.config/git 00000000000
  /opt/homebrew/bin/x 00000000100
  /Users/u/P.APP/Contents 00100000000
  /Users/u/.zshrc 00010000000
  /Users/u/.Zshrc 00010000000
  /Users/u/ſettings 00000000010
`,
  linux: `
  /Users/u 00000000000
  /Users/u/P 00000000000
  /Users/u/P/.git 10000000000
  /Users/u/P/.GIT/config 10000000000
  /Users/u/p/a.GIT/HOOKS/x 10000100000
  /Users/u/p/sub/../.git/x 10000000000
  /private/tmp/s1 00000000000
  /private/tmp/S1/x/.MOSS/y 00001000000
  /Users/u/Café/.vscode 01000001000
  /Users/u/Café/x 00000001000
  /Users/u/.config/git 00000000000
  /opt/homebrew/bin/x 00000000100
  /Users/u/P.APP/Contents 00100000000
  /Users/u/.zshrc 00010000000
  /Users/u/.Zshrc 00010000000
  /Users/u/ſettings 00000000010
`,
  windows: ``,
},
  windows: {
  macos: `
  C:\\Users\\u 0000000000
  C:\\Users\\u\\p 0000000000
  c:/users/U/P/.git 1000000000
  C:\\Users\\u\\p\\.GIT\\config 1000000000
  \\\\?\\C:\\Users\\u\\p\\a.git\\hooks\\x 1000000000
  C:\\Users\\u\\p\\sub\\..\\.git\\x 1000000000
  \\\\server\\share\\repo\\.git\\config 0000000001
  \\\\?\\UNC\\server\\share\\repo\\.vscode 0010000000
  C:\\Users\\RUNNER~1\\p\\.git 1000000000
  C:\\Users\\u\\settings.json:stream 0001000000
  C:\\Users\\u\\Desktop. \\x 0000100000
  D:\\data 0000001000
  C:relative\\x 0000000000
  C:\\Users\\u\\Café\\x 0000000100
  C:\\Users\\u\\Café\\x 0000000100
`,
  linux: `
  C:\\Users\\u 0000000000
  C:\\Users\\u\\p 0000000000
  c:/users/U/P/.git 1000000000
  C:\\Users\\u\\p\\.GIT\\config 1000000000
  \\\\?\\C:\\Users\\u\\p\\a.git\\hooks\\x 1000000000
  C:\\Users\\u\\p\\sub\\..\\.git\\x 1000000000
  \\\\server\\share\\repo\\.git\\config 0000000001
  \\\\?\\UNC\\server\\share\\repo\\.vscode 0010000000
  C:\\Users\\RUNNER~1\\p\\.git 1000000000
  C:\\Users\\u\\settings.json:stream 0001000000
  C:\\Users\\u\\Desktop. \\x 0000100000
  D:\\data 0000001000
  C:relative\\x 0000000000
  C:\\Users\\u\\Café\\x 0000000100
  C:\\Users\\u\\Café\\x 0000000100
`,
  windows: ``,
},
};
const PATH_TABLE = `
  v1 <B>/bin1,<B>/bin2,<B>/real2
  v2 <B>/bin2,<B>/real2,<B>/later
  v1 again <B>/bin1,<B>/bin2,<B>/real2
  v2 once its folder is there <B>/bin2,<B>/real2,<B>/later,<B>/real-later
  v1 again <B>/bin1,<B>/bin2,<B>/real2
  windows C:\\Windows,C:\\Program Files\\x,D:\\tools\\
  undefined 0
`;
