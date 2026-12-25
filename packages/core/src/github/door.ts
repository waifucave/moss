// GitHub for a sandboxed session, with the person's own sign-in and without giving it away. A command in the sandbox has no network and can't read the
// sign-in; the two stand-ins on its PATH (`stand-in.ts`) hand each call here, and the engine runs the person's real `gh` for it, that program alone:
//   * a look runs at once; an act is judged first, as this session's acts are (`judge`); what is not part of it is refused in one line (`calls.ts`);
//   * `gh` runs in an empty folder of the engine's, never in the session's: the repository comes by name, worked out in the sandbox from the folder's
//     remotes. Files a call names are read there and handed over; what it downloads is copied there;
//   * `git` works against a copy of the repository that the engine keeps (`<home>/github/repos`), fetched with the same sign-in; a push comes as a pack
//     and the branches it moves, which the engine puts into its copy and sends on.
// An ask lies in the session's folder and is a command's to write, so it is read as such: bounded, no links followed. The answers lie in the engine's own.
import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { constants, cp, lstat, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { filesOf, ghCall, OF_BRANCH, optionsOf, placesOf, quoted, repoOf } from "./calls";
import { placeStandIns } from "./stand-in";

export type GhOs = "macos" | "linux" | "windows";
/** One program run for the person: what it said goes to the two files. `code` undefined: it isn't there. */
export type GhRun = (argv: string[], o: { cwd: string; env: Record<string, string>; out: string; err: string; input?: string; signal: AbortSignal }) => Promise<number | undefined>;
/** What an act of the session's comes to: undefined, go on; else the line for the bot. */
export type GhJudge = (command: string, signal: AbortSignal) => Promise<string | undefined>;

export interface GithubDoorOptions {
  /** The MOSS home. */
  home: string; os: GhOs; run: GhRun; git: string;
  /** Git Bash's program, on Windows. */
  bash?: string;
  log?: (line: string) => void;
}
export interface GithubSession { env: Record<string, string>; close(): Promise<void> }

const RUN_MS = 9 * 60_000, FILE_MAX = 64 * 1024 * 1024, PACK_MAX = 2 * 1024 * 1024 * 1024, WORDS_MAX = 1024 * 1024, KEEP_MS = 14 * 24 * 3_600_000, FRESH_MS = 60_000;
const ASK = /^[A-Za-z0-9._]{6,40}$/;

/** The person's `gh` and git, with their own environment less what would let either ask or open something. */
export const personRun: GhRun = async (argv, o) => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(?:GIT_|GH_REPO$|GH_DEBUG$|DEBUG$|MOSS_)/.test(k)) env[k] = v;
  const own = await Promise.all([open(o.out, "w", 0o600), open(o.err, "w", 0o600)]);
  try {
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(argv, { cwd: o.cwd, env: { ...env, ...o.env }, stdin: o.input === undefined ? "ignore" : Bun.file(o.input), stdout: own[0].fd, stderr: own[1].fd, windowsHide: true });
    } catch { return undefined; }
    const stop = (): void => proc.kill();
    o.signal.addEventListener("abort", stop, { once: true });
    try { return await proc.exited; } finally { o.signal.removeEventListener("abort", stop); }
  } finally { await Promise.all(own.map((f) => f.close())); }
};

const said = async (path: string, max = WORDS_MAX): Promise<string> => readFile(path, "utf8").then((t) => t.slice(0, max), () => "");
/** A file of an ask's: a plain file in its folder, never through a link. */
async function asked(path: string, max = WORDS_MAX): Promise<Buffer | undefined> {
  let f: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (!(await lstat(path)).isFile()) return undefined;
    f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = await f.stat();
    return !st.isFile() || st.size > max ? undefined : await f.readFile();
  } catch { return undefined; } finally { await f?.close().catch(() => {}); }
}

export class GithubDoor {
  readonly #o: GithubDoorOptions;
  readonly #at: string;
  readonly #options = new Map<string, Map<string, boolean>>();
  /** One piece of work on a kept copy at a time. */
  readonly #copies = new Map<string, Promise<unknown>>();
  #placed: Promise<void> | undefined;
  #signedIn: { at: number; yes: Promise<boolean> } | undefined;

  constructor(o: GithubDoorOptions) { this.#o = o; this.#at = join(o.home, "github"); }

  /** `sandbox` with the engine's folder for this open to reading: the stand-ins, the answers and the kept copies. The rest of MOSS's home stays as it is. */
  reading<T extends { filesystem?: { allowRead?: string[] } }>(sandbox: T): T {
    return { ...sandbox, filesystem: { ...sandbox.filesystem, allowRead: [...new Set([...(sandbox.filesystem?.allowRead ?? []), this.#at])] } };
  }

  /** The stand-ins are in place: awaited before a session's runtime starts, so its first command finds them and not a `gh` of the system's. */
  ready(): Promise<void> {
    // (What an engine before this one left is nobody's.)
    return this.#placed ??= placeStandIns(join(this.#at, "bin"), this.#o.os, this.#o.bash).then(() => rm(join(this.#at, "answers"), { recursive: true, force: true })).then(() => void this.#sweep().catch(() => {}));
  }

  /** One runtime of a session: what its commands' environment gets. `asks`: a folder its commands may write. */
  session(s: { id: string; asks: string; env: Readonly<Record<string, string | undefined>>; judge: GhJudge; /** The way there is instead, beside "not signed in". */ otherwise?: () => string | undefined }): GithubSession {
    const bin = join(this.#at, "bin"), answers = join(this.#at, "answers", `${s.id.replace(/[^\w-]/g, "_")}-${randomUUID().slice(0, 8)}`);
    const ends = new AbortController(), known = new Map<string, { stop: AbortController; taken: number }>();
    const look = async (): Promise<void> => {
      const there = new Set(await readdir(s.asks).catch(() => [] as string[]));
      for (const [name, k] of known) if (!there.has(name)) { k.stop.abort(); known.delete(name); void rm(join(answers, name), { recursive: true, force: true }); }
      for (const name of there) {
        if (!ASK.test(name) || known.has(name) || ends.signal.aborted) continue;
        const dir = join(s.asks, name);
        if (!(await lstat(dir).then((x) => x.isDirectory(), () => false)) || known.has(name)) continue;
        const stop = new AbortController();
        known.set(name, { stop, taken: 0 });
        const signal = AbortSignal.any([stop.signal, ends.signal, AbortSignal.timeout(RUN_MS)]);
        void this.#answer(dir, join(answers, name), { judge: s.judge, otherwise: () => s.otherwise?.() ?? "They can sign in there once: gh auth login." }, signal).catch((e: unknown) => this.#o.log?.(`[github] a call wasn't answered: ${e instanceof Error ? e.message : String(e)}`));
      }
    };
    let looking: Promise<void> | undefined, again = false;
    const heard = (): void => {
      if (looking !== undefined) { again = true; return; }
      looking = look().catch(() => {}).finally(() => { looking = undefined; if (again) { again = false; heard(); } });
    };
    let w: FSWatcher | undefined;
    const ready = this.ready().then(async () => {
      await mkdir(answers, { recursive: true, mode: 0o755 });
      await mkdir(s.asks, { recursive: true, mode: 0o700 });
      if (ends.signal.aborted) return;
      w = watch(s.asks, { persistent: false }, heard);
      w.on("error", () => {});
      heard();
    }).catch((e: unknown) => this.#o.log?.(`[github] a session's calls can't be heard, so gh doesn't work in it: ${e instanceof Error ? e.message : String(e)}`));
    // git's settings for a command: github.com's addresses go to the stand-in. After any the session has already.
    const had = Number(s.env.GIT_CONFIG_COUNT ?? "0") || 0, env: Record<string, string> = {};
    const addresses = ["https://github.com/", "git@github.com:", "ssh://git@github.com/"];
    addresses.forEach((a, i) => { env[`GIT_CONFIG_KEY_${had + i}`] = "url.moss::https://github.com/.insteadOf"; env[`GIT_CONFIG_VALUE_${had + i}`] = a; });
    const path = s.env.PATH ?? process.env.PATH ?? "";
    return {
      env: { ...env, GIT_CONFIG_COUNT: String(had + addresses.length), PATH: path === "" ? bin : `${bin}${this.#o.os === "windows" ? ";" : delimiter}${path}`, GIT_TEMPLATE_DIR: s.env.GIT_TEMPLATE_DIR ?? join(bin, "template"), MOSS_GH_ASKS: s.asks, MOSS_GH_ANSWERS: answers },
      close: async () => { ends.abort(); await ready; w?.close(); await Promise.all([rm(answers, { recursive: true, force: true }), rm(s.asks, { recursive: true, force: true })]).catch(() => {}); },
    };
  }

  /** Copies nobody asked for in two weeks go. */
  async #sweep(): Promise<void> {
    const repos = join(this.#at, "repos");
    for (const owner of await readdir(repos).catch(() => [] as string[])) {
      for (const name of await readdir(join(repos, owner)).catch(() => [] as string[])) {
        const at = join(repos, owner, name);
        if (Date.now() - (await stat(join(at, "HEAD")).then((x) => x.mtimeMs, () => 0)) > KEEP_MS) await rm(at, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  /** One ask, to its end. */
  async #answer(dir: string, own: string, of: Pick<Ask, "judge" | "otherwise">, signal: AbortSignal): Promise<void> {
    await mkdir(join(own, "empty"), { recursive: true, mode: 0o755 });
    let turn = 0;
    const until = async (n: number): Promise<void> => {
      for (;;) {
        if (signal.aborted) throw new Error("the command ended");
        if (await lstat(join(dir, `ask${n}`)).then(() => true, () => false)) return;
        await new Promise((r) => setTimeout(r, 25));
      }
    };
    const say = async (lines: string): Promise<void> => { const at = join(own, `say${turn}`); await writeFile(`${at}.new`, `${lines}\n`, { mode: 0o644 }); await rename(`${at}.new`, at); };
    const next = async (): Promise<void> => { await until(++turn); };
    const x: Ask = { dir, own, ...of, signal, say, next };
    try {
      await next();
      await (await asked(join(dir, "address")) !== undefined ? this.#git(x) : this.#gh(x));
    } catch (e) {
      if (signal.aborted && !signal.reason?.toString().includes("Timeout")) return;
      await say(refusal(`moss: this GitHub call didn't work: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  async #run(x: Pick<Ask, "own" | "signal">, argv: string[], env: Record<string, string> = {}, input?: string): Promise<{ code: number | undefined; out: string; err: string }> {
    const n = randomUUID().slice(0, 8), out = join(x.own, `${n}.out`), err = join(x.own, `${n}.err`);
    const code = await this.#o.run(argv, { cwd: join(x.own, "empty"), signal: x.signal, out, err, ...(input === undefined ? {} : { input }),
      env: { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_NO_EXTENSION_UPDATE_NOTIFIER: "1", GH_PAGER: "cat", GH_EDITOR: "false", GH_BROWSER: "echo", GH_HOST: "github.com", NO_COLOR: "1", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env } });
    x.signal.throwIfAborted();
    return { code, out, err };
  }
  async #json(x: Ask, args: string[], env: Record<string, string>): Promise<Record<string, unknown> | string> {
    const r = await this.#run(x, ["gh", ...args], env);
    if (r.code !== 0) return (await said(r.err)).trim() || "gh didn't answer";
    try { return JSON.parse(await said(r.out)) as Record<string, unknown>; } catch { return "gh's answer couldn't be read"; }
  }

  /** Whether the person is signed in here, asked again after a minute. */
  #signed(x: Ask): Promise<boolean> {
    if (this.#signedIn === undefined || Date.now() - this.#signedIn.at > FRESH_MS) {
      const yes = this.#run({ own: x.own, signal: AbortSignal.timeout(20_000) }, ["gh", "auth", "status", "--hostname", "github.com"]).then((r) => r.code === 0, () => false);
      const now = { at: Date.now(), yes };
      this.#signedIn = now;
      void yes.then((ok) => { if (!ok && this.#signedIn === now) this.#signedIn = undefined; });
    }
    return this.#signedIn.yes;
  }
  #notSigned(x: Ask): string { return `moss: the person isn't signed in to GitHub's own program (gh) on this environment. ${x.otherwise()}`; }

  /** A command's options, from gh's own help. */
  async #optionsOf(x: Ask, command: string): Promise<Map<string, boolean>> {
    const had = this.#options.get(command);
    if (had !== undefined) return had;
    const r = await this.#run(x, ["gh", ...command.split(" "), "--help"]), found = r.code === 0 ? optionsOf(await said(r.out)) : new Map<string, boolean>();
    if (found.size > 0) this.#options.set(command, found);
    return found;
  }

  async #gh(x: Ask): Promise<void> {
    const raw = await asked(join(x.dir, "args"));
    if (raw === undefined) return x.say(refusal("moss: this call's words are too long; put the text in a file and name it (--body-file, --input)."));
    const args = raw.toString("utf8").split("\0").slice(0, -1);
    let call = ghCall(args);
    if (call.kind === "refused") return x.say(refusal(`moss: gh ${args.slice(0, 2).filter((a) => /^[\w-]+$/.test(a)).join(" ")} doesn't run here: ${call.why}`));
    if (!(await this.#signed(x))) return x.say(refusal(this.#notSigned(x)));
    if (call.command === "help") return this.#told(x, await this.#run(x, ["gh", ...call.rest, "--help"]));
    if (call.command === "auth status") return this.#told(x, await this.#run(x, ["gh", "auth", "status", "--hostname", "github.com"]));
    const remotes = remotesOf((await asked(join(x.dir, "remotes")))?.toString("utf8") ?? ""), branch = (await asked(join(x.dir, "branch")))?.toString("utf8").trim() ?? "";
    const given = (await asked(join(x.dir, "repo")))?.toString("utf8") ?? "", repo = repoOf(given) ?? remotes.find((r) => r.chosen)?.repo ?? remotes.find((r) => r.name === "upstream")?.repo ?? remotes.find((r) => r.name === "origin")?.repo ?? remotes[0]?.repo;
    const env: Record<string, string> = repo === undefined ? {} : { GH_REPO: repo };
    const options = await this.#optionsOf(x, call.command);
    const rest = [...call.rest];
    if (call.kind === "clone") return this.#clone(x, rest, options);
    if (call.kind === "checkout") return this.#checkout(x, rest, options, { env, remotes, branch, repo });

    // The files it names, handed over by the sandbox's side; what is piped in too.
    const files = filesOf(call.command, rest, options);
    if (files.length > 40) return x.say(refusal("moss: too many files in one gh call."));
    let input: string | undefined;
    if (files.length > 0) {
      await x.say(files.map((f, i) => (f.path === "-" ? `cat > "$d/f${i}"` : `cat -- ${sh(f.path)} > "$d/f${i}" || exit 1`)).join("\n"));
      await x.next();
      for (const [i, f] of files.entries()) {
        const body = await asked(join(x.dir, `f${i}`), FILE_MAX);
        if (body === undefined) return x.say(refusal(`moss: ${f.path} couldn't be handed to gh (at most 64 MB a file).`));
        // By its own name: a gist or a release shows it.
        const folder = join(x.own, `in${i}`), name = f.path === "-" ? "text" : f.path.split(/[\\/]/).at(-1)!.replace(/[\0/\\]/g, "") || "file";
        await mkdir(folder, { mode: 0o700 });
        const at = join(folder, name === "." || name === ".." ? "file" : name);
        await writeFile(at, body, { mode: 0o600 });
        if (f.path === "-" && call.command !== "gist create" && !call.command.startsWith("release ")) { input ??= at; continue; }
        rest[f.at] = f.put(at);
      }
    } else if (["secret set", "variable set"].includes(call.command) && !rest.some((a) => /^(?:-b|--body)/.test(a))) {
      await x.say('cat > "$d/f0"'); await x.next();
      const body = await asked(join(x.dir, "f0"), WORDS_MAX);
      if (body !== undefined) { input = join(x.own, "piped"); await writeFile(input, body, { mode: 0o600 }); }
    }
    // A GraphQL question whose words were in a file is known now.
    if (call.command === "api" && files.length > 0) {
      const texts = await Promise.all(files.map(async (f, i) => ((await asked(join(x.dir, `f${i}`), FILE_MAX))?.toString("utf8") ?? "")));
      const named = files.findIndex((f) => rest[f.at]?.includes("query=") === true || call.kind !== "refused" && call.rest[f.at]?.startsWith("query=") === true);
      const whole = files.findIndex((f) => (call as { rest: string[] }).rest[f.at - 1] === "--input" || (call as { rest: string[] }).rest[f.at]?.startsWith("--input=") === true);
      let question = named >= 0 ? texts[named] : undefined;
      if (question === undefined && whole >= 0) try { const q = (JSON.parse(texts[whole]!) as { query?: unknown }).query; if (typeof q === "string") question = q; } catch { /* no question to read */ }
      if (question !== undefined) call = ghCall(args, question);
      if (call.kind === "refused") return x.say(refusal(`moss: ${call.why}`));
    }

    // The pull request of the branch the folder is on, where none is named.
    const places = placesOf(rest, options);
    if (OF_BRANCH.has(call.command) && places.length === 0 && branch !== "") rest.push(branch);
    if (call.command === "repo view" && places.length === 0 && repo !== undefined) rest.push(repo);
    const named = (long: string, short: string): boolean => rest.some((a) => a === long || a.startsWith(`${long}=`) || a === short || (short.length === 2 && a.startsWith(short) && !a.startsWith("--")));
    if (call.command === "pr create") {
      if (!named("--head", "-H")) { if (branch === "") return x.say(refusal("moss: name the branch with --head.")); rest.push("--head", branch); }
      const fill = rest.findIndex((a) => ["--fill", "-f", "--fill-first", "--fill-verbose"].includes(a));
      if (fill >= 0) {
        rest.splice(fill, 1);
        await x.say(`git log -1 --format=%s > "$d/title" && git log -1 --format=%b > "$d/body" || exit 1`); await x.next();
        if (!named("--title", "-t")) rest.push("--title", (await asked(join(x.dir, "title")))?.toString("utf8").trim() ?? "");
        if (!named("--body", "-b") && !named("--body-file", "-F")) rest.push("--body", (await asked(join(x.dir, "body")))?.toString("utf8").trim() ?? "");
      }
    }
    // What it downloads goes into the engine's folder, and the sandbox's side copies it to where it was asked.
    const into = call.command === "run download" || call.command === "release download" ? join(x.own, "give") : undefined;
    let where = ".", name: string | undefined, over = true;
    if (into !== undefined) {
      await mkdir(into, { mode: 0o755 });
      const dir = taken(rest, "--dir", "-D"); if (dir !== undefined) where = dir;
      const file = call.command === "release download" ? taken(rest, "--output", "-O") : undefined;
      if (call.command === "release download") {
        over = rest.includes("--clobber"); const skip = rest.includes("--skip-existing");
        for (const f of ["--clobber", "--skip-existing"]) { const i = rest.indexOf(f); if (i >= 0) rest.splice(i, 1); }
        if (skip) over = false;
      }
      if (file === "-") rest.push("--output", "-"); else if (file !== undefined) { name = file; rest.push("--output", join(into, "file")); } else rest.push("--dir", into);
    }
    if (call.kind === "act") {
      const no = await x.judge(["gh", ...args].map(quoted).join(" "), x.signal);
      if (no !== undefined) return x.say(refusal(`moss: ${no}`));
    }
    const words = call.command === "api" ? ["api"] : call.command.split(" ");
    const r = await this.#run(x, ["gh", ...words, ...rest], env, input);
    if (into !== undefined && r.code === 0) {
      const copy = name !== undefined ? `[ ! -e ${sh(name)} ] || ${over ? ":" : `{ echo "$(basename ${sh(name)}) is there already (--clobber writes over it)" >&2; exit 1; }`}\ncp "$s/give/file" ${sh(name)} || exit 1`
        : `mkdir -p ${sh(where)} && cp -R${over ? "" : "n"} "$s/give/." ${sh(where)} || exit 1`;
      return this.#told(x, r, `${copy}\n`);
    }
    return this.#told(x, r);
  }

  /** What gh said, as it said it. */
  async #told(x: Ask, r: { code: number | undefined; out: string; err: string }, before = ""): Promise<void> {
    if (r.code === undefined) return x.say(refusal(this.#notSigned(x)));
    const name = (p: string): string => p.split(/[\\/]/).at(-1)!;
    // (Files of the engine's are its own to read; a command of the sandbox's reads these two.)
    await x.say(`${before}cat "$s/${name(r.out)}"; cat "$s/${name(r.err)}" >&2; exit ${r.code}`);
  }

  async #clone(x: Ask, rest: string[], options: Map<string, boolean>): Promise<void> {
    const upTo = rest.indexOf("--"), mine = upTo < 0 ? rest : rest.slice(0, upTo), forGit = upTo < 0 ? [] : rest.slice(upTo + 1);
    const [what, dir] = placesOf(mine, options).map((p) => p.said);
    if (what === undefined) return x.say(refusal("moss: name the repository: gh repo clone owner/name."));
    let repo = repoOf(what);
    if (repo === undefined && /^[\w.-]+$/.test(what)) { const me = await this.#json(x, ["api", "user"], {}); if (typeof me !== "string" && typeof me.login === "string") repo = repoOf(`${me.login}/${what}`); }
    if (repo === undefined) return x.say(refusal("moss: gh here reaches github.com alone, by owner/name."));
    const of = await this.#json(x, ["repo", "view", repo, "--json", "nameWithOwner,parent"], {});
    if (typeof of === "string") return x.say(refusal(of));
    const at = dir ?? repo.split("/")[1]!, up = of.parent as { name?: unknown; owner?: { login?: unknown } } | null;
    const above = up === null || up === undefined ? undefined : repoOf(`${String(up.owner?.login)}/${String(up.name)}`);
    return x.say(`git clone ${forGit.map(sh).join(" ")} https://github.com/${repo}.git ${sh(at)} || exit $?\n${above === undefined ? "" : `git -C ${sh(at)} remote add upstream https://github.com/${above}.git\n`}exit 0`);
  }

  async #checkout(x: Ask, rest: string[], options: Map<string, boolean>, at: { env: Record<string, string>; remotes: Remote[]; branch: string; repo: string | undefined }): Promise<void> {
    const named = taken(rest, "--repo", "-R"), repo = (named === undefined ? undefined : repoOf(named)) ?? at.repo, as = taken(rest, "--branch", "-b"), what = placesOf(rest, options)[0]?.said;
    if (what === undefined) return x.say(refusal("moss: name the pull request: gh pr checkout 123."));
    if (repo === undefined) return x.say(refusal("moss: go into the repository's folder first (gh repo clone owner/name makes one)."));
    const pr = await this.#json(x, ["pr", "view", what, "--repo", repo, "--json", "number,headRefName,isCrossRepository,headRepositoryOwner"], at.env);
    if (typeof pr === "string") return x.say(refusal(pr));
    const head = String(pr.headRefName), n = Number(pr.number);
    if (!Number.isInteger(n) || !/^[^\s~^:?*[\\\0-\x1f-][^\s~^:?*[\\\0-\x1f]*$/.test(head) || head.includes("..")) return x.say(refusal("moss: that pull request's branch couldn't be read."));
    const remote = at.remotes.find((r) => r.repo?.toLowerCase() === repo.toLowerCase())?.name ?? `https://github.com/${repo}.git`, ref = `refs/pull/${n}/head`;
    const local = as ?? head, detach = rest.includes("--detach"), force = rest.includes("--force") || rest.includes("-f"), deep = rest.includes("--recurse-submodules");
    const fetch = `MOSS_GH_REFS=${ref} git fetch ${sh(remote)} ${ref} || exit $?`;
    const go = detach ? "git checkout --detach FETCH_HEAD || exit $?"
      : `if git show-ref --verify -q ${sh(`refs/heads/${local}`)}; then git checkout ${sh(local)} -- && git ${force ? "reset --hard" : "merge --ff-only"} FETCH_HEAD || exit $?; else git checkout -b ${sh(local)} FETCH_HEAD || exit $?; fi\n`
        // (Where its config is held, below fully automatic, the branch is there all the same, only not tied to GitHub's.)
        + `{ git config ${sh(`branch.${local}.remote`)} ${sh(remote)} && git config ${sh(`branch.${local}.merge`)} ${sh(pr.isCrossRepository === true ? ref : `refs/heads/${head}`)}; } 2>/dev/null`;
    return x.say(`${fetch}\n${go}\n${deep ? "git submodule update --init --recursive || exit $?\n" : ""}exit 0`);
  }

  /** git's own words to the person's GitHub: their sign-in through gh, and nothing of a repository's runs. */
  #gitArgs(...args: string[]): string[] {
    return [this.#o.git, "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", ...args];
  }
  async #alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.#copies.get(key) ?? Promise.resolve(), now = before.then(work, work), kept = now.catch(() => {});
    this.#copies.set(key, kept);
    void kept.then(() => { if (this.#copies.get(key) === kept) this.#copies.delete(key); });
    return now;
  }

  async #git(x: Ask): Promise<void> {
    const repo = repoOf((await asked(join(x.dir, "address")))?.toString("utf8") ?? "");
    if (repo === undefined) return x.say(refusal("moss: git here reaches repositories on github.com by owner/name."));
    if (!(await this.#signed(x))) return x.say(refusal(this.#notSigned(x)));
    const key = repo.toLowerCase(), copy = join(this.#at, "repos", ...`${key}.git`.split("/")), from = `https://github.com/${repo}.git`;
    const more = ((await asked(join(x.dir, "refs")))?.toString("utf8") ?? "").split(/\s+/).filter((r) => /^refs\/pull\/\d+\/head$/.test(r));
    const failed = await this.#alone(key, async () => {
      if (!(await stat(join(copy, "HEAD")).then(() => true, () => false))) {
        await mkdir(join(copy, ".."), { recursive: true, mode: 0o755 });
        const made = await this.#run(x, this.#gitArgs("init", "-q", "--bare", copy));
        if (made.code !== 0) return said(made.err);
        for (const [k, v] of [["uploadpack.allowFilter", "true"], ["uploadpack.allowAnySHA1InWant", "true"]] as const) await this.#run(x, this.#gitArgs("-C", copy, "config", k, v));
      }
      const got = await this.#run(x, this.#gitArgs("-C", copy, "fetch", "--prune", "--no-write-fetch-head", from, "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*", ...more.map((r) => `+${r}:${r}`)));
      if (got.code !== 0) return (await said(got.err)).trim() || "the repository couldn't be fetched";
      const head = await this.#run(x, this.#gitArgs("ls-remote", "--symref", from, "HEAD")), at = /^ref: (refs\/heads\/\S+)\tHEAD$/m.exec(await said(head.out))?.[1];
      if (at !== undefined) await this.#run(x, this.#gitArgs("-C", copy, "symbolic-ref", "HEAD", at));
      const now = new Date(); await utimes(join(copy, "HEAD"), now, now).catch(() => {});
      return undefined;
    });
    if (failed !== undefined) return x.say(refusal(failed));
    await x.say(`copy=${sh(copy)}`);
    // A fetch ends here; a push comes back with what it moves.
    await x.next();
    if ((await asked(join(x.dir, "what")))?.toString("utf8").trim() !== "push") return;
    const moves = ((await asked(join(x.dir, "moves")))?.toString("utf8") ?? "").split("\n").filter(Boolean).map((l) => /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) (refs\/\S+)$/.exec(l));
    if (moves.length === 0 || moves.length > 200 || moves.some((m) => m === null)) return x.say(refusal("moss: that push couldn't be read."));
    const to = moves.map((m) => ({ old: m![1]!, sha: m![2]!, ref: m![3]! })), gone = (sha: string): boolean => /^0+$/.test(sha);
    const no = await x.judge(["git", "push", from, ...to.map((m) => (gone(m.sha) ? `:${m.ref}` : `${m.sha}:${m.ref}`))].map(quoted).join(" "), x.signal);
    if (no !== undefined) return x.say(refusal(`moss: ${no}`));
    const wrong = await this.#alone(key, async () => {
      if (to.some((m) => !gone(m.sha))) {
        const pack = join(x.dir, "pack"), own = join(x.own, "pack");
        const st = await lstat(pack).catch(() => undefined);
        if (st === undefined || !st.isFile() || st.size > PACK_MAX) return "what is new couldn't be handed over (at most 2 GB)";
        await cp(pack, own, { dereference: false });
        const kept = await this.#run(x, this.#gitArgs("-C", copy, "index-pack", "--stdin", "--strict", "--fix-thin"), {}, own);
        if (kept.code !== 0) return (await said(kept.err)).trim();
      }
      // Each branch moves only from where the push saw it.
      const sent = await this.#run(x, this.#gitArgs("-C", copy, "push", ...to.map((m) => `--force-with-lease=${m.ref}:${gone(m.old) ? "" : m.old}`), from, ...to.map((m) => `${gone(m.sha) ? "" : m.sha}:${m.ref}`)));
      return sent.code === 0 ? undefined : (await said(sent.err)).trim() || "GitHub didn't take it";
    });
    await x.say(wrong === undefined ? "exit 0" : refusal(wrong));
  }
}

interface Ask { dir: string; own: string; judge: GhJudge; otherwise(): string; signal: AbortSignal; say(lines: string): Promise<void>; next(): Promise<void> }
interface Remote { name: string; repo?: string; chosen: boolean }
/** Always quoted: what an answer names is another's words. */
const sh = (a: string): string => `'${a.replaceAll("'", `'\\''`)}'`;
const refusal = (line: string): string => `printf '%s\\n' ${sh(line)} >&2; exit 1`;
/** Takes a value option out of the arguments. */
function taken(rest: string[], long: string, short: string): string | undefined {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--") return undefined;
    if (a === long || a === short) return rest.splice(i, 2)[1];
    if (a.startsWith(`${long}=`)) return rest.splice(i, 1)[0]!.slice(long.length + 1);
    if (a.startsWith(short) && a.length > 2 && !a.startsWith("--")) return rest.splice(i, 1)[0]!.slice(2);
  }
  return undefined;
}
function remotesOf(text: string): Remote[] {
  const out = new Map<string, Remote>();
  for (const line of text.split("\n")) {
    const m = /^remote\.(.+)\.(url|gh-resolved) (.+)$/.exec(line);
    if (m === null) continue;
    const r = out.get(m[1]!) ?? { name: m[1]!, chosen: false };
    if (m[2] === "gh-resolved") r.chosen = true; else { const repo = repoOf(m[3]!); if (repo !== undefined && r.repo === undefined) r.repo = repo; }
    out.set(m[1]!, r);
  }
  return [...out.values()].filter((r) => r.repo !== undefined && !r.name.startsWith("-"));
}
