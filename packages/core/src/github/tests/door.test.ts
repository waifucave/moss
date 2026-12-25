// A sandboxed command's gh and git, through the engine: with a stand-in for the person's gh and repositories made here. No account, no network.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostOsOf } from "../../runtime-sdk/turn-loop/home-deny";
import { GithubDoor, personRun, type GithubSession } from "../door";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-gh-")));
const at = (...p: string[]) => join(root, ...p);
/** The person's gh, made up: signed in while `signed` is there; it notes each call, with the folder and the repository it ran with. */
const FAKE = `#!/bin/sh
printf '%s|%s|%s\\n' "$*" "\${GH_REPO:-}" "$(ls -A . | wc -l | tr -d ' ')" >> "${root}/calls"
case "$*" in
*--help) printf 'FLAGS\\n  -R, --repo name   Repository\\n  -q, --jq expression   Filter\\n  -D, --dir string   Where\\n  -F, --body-file file   Text\\n  -t, --title string   Title\\n  -b, --body string   Text\\n  -H, --head branch   Branch\\n  -f, --fill   Fill\\n';;
"auth status"*) [ -e "${root}/signed" ] || { echo "not logged in" >&2; exit 1; }; echo "Logged in to github.com account sam";;
"auth git-credential"*) echo username=x; echo password=x;;
"repo list"*) printf 'acme/thing\\nacme/other\\n';;
"issue view 9"*) echo "no issue 9" >&2; exit 4;;
"repo view"*) echo '{"nameWithOwner":"acme/thing","parent":null}';;
"pr view 7"*) echo '{"number":7,"headRefName":"idea","isCrossRepository":true,"headRepositoryOwner":{"login":"lin"}}';;
"run download"*) while [ $# -gt 0 ]; do [ "$1" = --dir ] && { mkdir -p "$2/logs"; echo built > "$2/logs/out.txt"; }; shift; done;;
"issue comment"*) while [ $# -gt 0 ]; do case $1 in -F) echo "said: $(cat "$2")";; esac; shift; done;;
*) echo "ran: $*";;
esac
`;
let door: GithubDoor, open: GithubSession | undefined;
const judged: string[] = [];
let answer: string | undefined;

beforeAll(() => {
  for (const d of ["person", "personbin", "home", "work", "asks"]) mkdirSync(at(d), { recursive: true });
  writeFileSync(at("personbin", "gh"), FAKE); chmodSync(at("personbin", "gh"), 0o755);
  // The person's GitHub, for git: a folder here.
  writeFileSync(at("person", ".gitconfig"), `[url "${at("hub").replaceAll("\\", "/")}/"]\n\tinsteadOf = https://github.com/\n[user]\n\tname = Sam\n\temail = sam@example.com\n[init]\n\tdefaultBranch = main\n`);
  const git = (cwd: string, ...a: string[]) => { const r = Bun.spawnSync(["git", ...a], { cwd, env: { ...process.env, HOME: at("person"), GIT_CONFIG_NOSYSTEM: "1" } }); if (r.exitCode !== 0) throw new Error(r.stderr.toString()); };
  mkdirSync(at("seed")); git(at("seed"), "init", "-q", "-b", "main");
  writeFileSync(at("seed", "a.txt"), "one\n"); git(at("seed"), "add", "."); git(at("seed"), "commit", "-qm", "one");
  mkdirSync(at("hub", "acme"), { recursive: true }); git(root, "clone", "-q", "--bare", at("seed"), at("hub", "acme", "thing.git"));
  git(at("seed"), "checkout", "-qb", "idea"); writeFileSync(at("seed", "idea.txt"), "idea\n"); git(at("seed"), "add", "."); git(at("seed"), "commit", "-qm", "idea");
  git(at("seed"), "push", "-q", at("hub", "acme", "thing.git"), "idea:refs/pull/7/head");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(async () => { await open?.close(); open = undefined; judged.length = 0; answer = undefined; });

/** A command in a session's shell, with the session's environment and none of the person's. */
async function shell(command: string, cwd = at("work")): Promise<{ code: number; out: string; err: string }> {
  if (open === undefined) {
    door = new GithubDoor({ home: at("home"), os: hostOsOf(), git: "git",
      run: (argv, o) => personRun(argv[0] === "gh" ? [at("personbin", "gh"), ...argv.slice(1)] : argv, { ...o, env: { ...o.env, HOME: at("person"), GIT_CONFIG_NOSYSTEM: "1", PATH: `${at("personbin")}:${process.env.PATH}` } }) });
    await door.ready();
    open = door.session({ id: "s_1", asks: at("asks"), env: { PATH: process.env.PATH }, judge: async (c) => { judged.push(c); return answer; }, otherwise: () => "The way there is the connector." });
  }
  const p = Bun.spawn(["sh", "-c", command], { cwd, env: { ...open.env, HOME: at("work"), TMPDIR: tmpdir(), GIT_CONFIG_NOSYSTEM: "1" }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}
const calls = () => readFileSync(at("calls"), "utf8").trim().split("\n");

// (Windows: whether the sandbox's account takes this way is its own question.)
describe.skipIf(process.platform === "win32")("gh in a session's command", () => {
  beforeAll(() => { writeFileSync(at("signed"), ""); });

  test("a look runs at once, in a pipe and beside other commands, with gh's own output and end", async () => {
    expect(await shell("gh repo list | head -1; gh repo list | wc -l | tr -d ' '")).toEqual({ code: 0, out: "acme/thing\n2\n", err: "" });
    expect(await shell("gh issue view 9 || echo no")).toEqual({ code: 0, out: "no\n", err: "no issue 9\n" });
    expect(judged).toEqual([]);
  });

  test("an act is judged first, by its exact words; refused, nothing runs", async () => {
    answer = "a card asks the person; run it again once they said yes.";
    const no = await shell("gh issue create --title 'A new one' --body b");
    expect([no.code, no.err]).toEqual([1, "moss: a card asks the person; run it again once they said yes.\n"]);
    expect(judged).toEqual(["gh issue create --title 'A new one' --body b"]);
    expect(calls().some((c) => c.startsWith("issue create --title"))).toBe(false);
    answer = undefined;
    expect((await shell("gh issue create --title 'A new one' --body b")).out).toBe("ran: issue create --title A new one --body b\n");
  });

  test("the sign-in's own commands are refused in one line and never reach gh", async () => {
    const r = await shell("gh auth token");
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err).toStartWith("moss: gh auth token doesn't run here: that is the person's own sign-in to GitHub");
    expect(calls().some((c) => c.startsWith("auth token"))).toBe(false);
  });

  test("a file the call names is read by the command's own side, and so is what is piped in", async () => {
    writeFileSync(at("work", "note.md"), "from the file");
    expect((await shell("gh issue comment 3 -F note.md")).out).toBe("said: from the file\n");
    expect((await shell("gh issue comment 3 -F missing.md")).code).toBe(1);
    expect(judged.length).toBe(1);
  });

  test("clone, the repository of the folder, a branch's pull request, a checkout and a download, all written by the command's side", async () => {
    expect((await shell("gh repo clone acme/thing")).code).toBe(0);
    const dir = at("work", "thing");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n");
    // The address in its settings is GitHub's own.
    expect(readFileSync(join(dir, ".git", "config"), "utf8")).toContain("url = https://github.com/acme/thing.git");
    await shell("gh pr view", dir);
    // By name, in an empty folder, for the branch the folder is on.
    expect(calls().at(-1)).toBe("pr view main|acme/thing|0");
    const out = await shell("gh pr checkout 7 && git branch --show-current && cat idea.txt", dir);
    expect([out.code, out.out.trim().split("\n").slice(-2)]).toEqual([0, ["idea", "idea"]]);
    expect((await shell("gh run download 12 -D got", dir)).code).toBe(0);
    expect(readFileSync(join(dir, "got", "logs", "out.txt"), "utf8")).toBe("built\n");
  });

  test("git fetches at once; a push is judged and then stands on GitHub; a refused one doesn't", async () => {
    const hub = () => Bun.spawnSync(["git", "-C", at("hub", "acme", "thing.git"), "for-each-ref", "--format=%(refname)", "refs/heads"]).stdout.toString();
    const as = "git -c user.name=Bot -c user.email=bot@example.com";
    const r = await shell(`git clone -q git@github.com:acme/thing.git two && cd two && git checkout -qb new && echo two > b.txt && git add . && ${as} commit -qm two && git push -u origin new`);
    expect([r.code, judged.length]).toEqual([0, 1]);
    expect(judged[0]).toMatch(/^git push https:\/\/github\.com\/acme\/thing\.git [0-9a-f]{40}:refs\/heads\/new$/);
    expect(hub()).toBe("refs/heads/main\nrefs/heads/new\n");
    answer = "the person declined it.";
    const no = await shell("git push origin new:other; git pull -q && git status -sb | head -1", at("work", "two"));
    expect(no.err).toContain("remote: moss: the person declined it.");
    expect(no.out).toBe("## new...origin/new\n");
    expect(hub()).not.toContain("other");
    answer = undefined;
    expect((await shell("git push origin :new", at("work", "two"))).code).toBe(0);
    expect(hub()).toBe("refs/heads/main\n");
  });

  test("nothing of a call stays behind", async () => {
    await shell("gh repo list");
    await Bun.sleep(300);
    expect(readdirSync(at("asks"))).toEqual([]);
    expect(readdirSync(open!.env.MOSS_GH_ANSWERS!)).toEqual([]);
  });

  test("not signed in: one line, with the way there is instead", async () => {
    rmSync(at("signed"));
    try {
      expect((await shell("gh repo list")).err).toBe("moss: the person isn't signed in to GitHub's own program (gh) on this environment. The way there is the connector.\n");
      expect((await shell("git clone https://github.com/acme/thing.git three")).err).toContain("isn't signed in");
      expect(existsSync(at("work", "three"))).toBe(false);
    } finally { writeFileSync(at("signed"), ""); }
  });
});
