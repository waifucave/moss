import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helpAsked, mainUsage, usageEntries, usageOf } from "../src/usage";
import { runCli } from "./helpers/run-cli";

// `--help` was taken for a folder, a name or nothing at all: `moss trust --help` trusted a folder named --help, and
// `moss init --help` and `moss daemon stop --help` did their work.
const STARTED = ["trust", "init", "daemon stop", "daemon run", "autostart disable", "supervise", "engine reset", "ping", "trust remove", "plugin claude install", "-p"];
const ASKED = [
  ...STARTED, "daemon", "autostart", "autostart remove", "server install", "erase", "status", "doctor", "sessions", "send", "watch", "interrupt", "compact", "agents", "resume",
  "skills", "code", "login", "logout", "credentials", "model", "settings", "settings list", "session delete", "bot delete", "account delete", "device", "device leave",
  "plugin", "plugin update", "mcp", "mcp add", "bg", "routines", "routines create", "app", "migrate", "migrate-project", "quarantine",
];

test.each(ASKED)("moss %s --help and -h ask for its usage, which names it", async (c) => {
  for (const flag of ["--help", "-h"]) {
    const argv = [...c.split(" "), flag];
    expect(helpAsked(argv)).toBe(true);
    expect(await usageOf(argv, "usage: moss autostart")).toContain(c.split(" ")[0]!);
  }
});

test("--help prints a command's usage, succeeds and does nothing", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-help-home-")), cwd = mkdtempSync(join(tmpdir(), "moss-help-cwd-"));
  const wrong: string[] = [], left = [...STARTED];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c = left.shift(); c !== undefined; c = left.shift()) {
      const r = await runCli([...c.split(" "), "--help"], { home, cwd });
      if (r.code !== 0 || !r.out.includes(c.split(" ")[0]!) || r.err.trim() !== "") wrong.push(`${c}: ${r.code} ${r.out.slice(0, 80)} ${r.err.slice(0, 80)}`);
    }
  }));
  expect(wrong).toEqual([]);
  expect(readdirSync(home)).toEqual([]);
  expect(readdirSync(cwd)).toEqual([]);
}, 120_000);

test("--help inside a person's own text or another program's arguments is theirs", () => {
  for (const argv of [["send", "new", "--help"], ["resume", "abc", "--help"], ["code", "-p", "--help"], ["mcp", "add", "x", "--", "prog", "--help"], ["routines", "create", "0 9 * * *", "--", "--help"]])
    expect(helpAsked(argv)).toBe(false);
});

test("moss engine --help names each of its verbs", async () => {
  const help = await usageOf(["engine", "--help"], "");
  for (const verb of ["install", "prepare", "reset"]) expect(help).toContain(`engine ${verb}`);
});

test("a command that isn't one gets no help of its own", () => {
  expect(helpAsked(["statsu", "--help"])).toBe(false);
});

test("a command's lines are whole, with the ones that go on from them", () => {
  const routines = usageEntries(mainUsage("1.0.0"), "routines").join("\n");
  expect(routines).toContain("routines [list]");
  expect(routines).toContain("routines disable <id>");
  expect(usageEntries(mainUsage("1.0.0"), "erase")).toHaveLength(1);
});
