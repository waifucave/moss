// What a bot is told when a command fails at a closed sign-in place, and when a service's page answers as a private one does (`closed-sign-ins.ts`).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SECRET_READ_PLACES } from "../../../src/contracts/fence";
import type { PluginRecord } from "../../../src/contracts/plugin-registry";
import { closedPlaceLine, closedPlaceOf, privatePageLine, privatePageOf, programsOf, SIGN_INS, wayTo } from "../../../src/runtime-sdk/turn-loop/closed-sign-ins";
import { forgetPlaces } from "../../../src/fence/secret-reads";
import { CONNECTORS, MAC_PARTS } from "../../../src/registry/connector-list";

const own = (id: string, enabled = false) => ({ id, state: enabled ? "running" : "off", enabled, manifest: {} }) as unknown as PluginRecord;
const BOT = { plugins: [own("moss/github"), own("moss/slack")], proposes: true, os: "linux", outside: true };
const refused = (...paths: string[]) => `failed to read configuration\n[exit 1]\n<sandbox_violations>\n${paths.map((p) => `gh(71) deny(1) file-read-data ${p}`).join("\n")}\n</sandbox_violations>`;

function home(...files: string[]): string {
  const at = realpathSync(mkdtempSync(join(tmpdir(), "moss-closed-")));
  for (const f of files) { mkdirSync(dirname(join(at, f)), { recursive: true }); writeFileSync(join(at, f), "dummy"); }
  forgetPlaces();
  return at;
}

describe("a command that failed at a closed sign-in place", () => {
  test("the place is known from the path that was refused, whatever the program: whose it is, that it is closed, and Suggest with the connector's id", () => {
    const user = home();
    try {
      for (const command of ["gh auth status", "cat ~/.config/gh/hosts.yml", "./my-script"]) {
        const at = closedPlaceOf({ command, output: refused(join(user, "Documents/x"), join(user, ".config/gh/config.yml")), userHome: user, os: "macos" })!;
        expect(closedPlaceLine(at, BOT)).toBe("moss: this command was stopped at the GitHub CLI's sign-in (~/.config/gh), which is closed to bots. "
          + "MOSS connects GitHub itself: propose it now with Suggest, id \"github\" (load Suggest with Glossary if you don't have it), instead of saying that you can't.");
      }
    } finally { rmSync(user, { recursive: true, force: true }); }
  });

  test("connected already: its tools are there. A session that can't propose says where the user connects it", () => {
    const at = { place: ".config/gh", whose: "the GitHub CLI's sign-in", service: "github" };
    expect(closedPlaceLine(at, { ...BOT, plugins: [own("moss/github", true)] })).toEndWith("closed to bots. GitHub is connected in MOSS already: find its tools with Glossary and use those.");
    expect(closedPlaceLine(at, { ...BOT, proposes: false })).toEndWith("MOSS connects GitHub itself: say that the user can connect it in MOSS, Settings, Plugins, and its tools are here then.");
  });

  test("a place MOSS has no connector for: the user can run it themselves, and a bot may ask to run it outside the sandbox, as before", () => {
    const user = home();
    try {
      const line = (path: string, outside: boolean) => closedPlaceLine(closedPlaceOf({ command: "x", output: refused(join(user, path)), userHome: user, os: "macos" })!, { ...BOT, outside });
      expect(line(".azure/token", true)).toBe("moss: this command was stopped at the Azure CLI's sign-in (~/.azure), which is closed to bots. The user can run this command themselves, or you ask to run this one command outside the sandbox.");
      expect(line(".npmrc", false)).toBe("moss: this command was stopped at a place that holds a package registry's token (~/.npmrc), which is closed to bots. The user can run this command themselves.");
    } finally { rmSync(user, { recursive: true, force: true }); }
  });

  test("where the system names no path: the program that keeps its sign-in there, when that place is on the disk; one that failed for another reason gets no line", () => {
    const user = home(".config/gh/hosts.yml");
    try {
      const at = (command: string, os: "linux" | "macos" = "linux") => closedPlaceOf({ command, output: "To get started, please run: gh auth login\n[exit 4]", userHome: user, os })?.place;
      expect([at("gh repo list"), at("cd work && GH_PAGER= /usr/bin/gh search repos x | head"), at("git status"), at("echo gh"), at("glab issue list")]).toEqual([".config/gh", ".config/gh", undefined, undefined, undefined]);
      expect(programsOf("cd work && GH_PAGER= /usr/bin/gh search repos x | head")).toEqual(["cd", "gh", "head"]);
      // A pipe or the command after it covers the failure: the system's refusal in the output says it, and a command that ended well gets no line.
      const covered = (output: string, command = "gh auth status 2>&1 | head -5") => closedPlaceOf({ command, output, userHome: user, os: "macos", failed: false })?.place;
      expect([covered("failed to read configuration: open config.yml: operation not permitted"), covered("gh version 2.80.0"), covered("ls: x: Operation not permitted", "ls x | head")]).toEqual([".config/gh", undefined, undefined]);
      // A failure with an ordinary refusal in it is no closed place's.
      expect(closedPlaceOf({ command: "make", output: refused(join(user, "Documents/a.txt"), "/private/etc/x"), userHome: user, os: "macos" })).toBeUndefined();
    } finally { rmSync(user, { recursive: true, force: true }); }
  });

  test("every place named here is on the one list, and every service is one MOSS offers, or soon does; one it doesn't is said like a place with none", () => {
    expect(closedPlaceLine({ place: ".x", whose: "x's sign-in", service: "not-offered" }, BOT)).toEndWith("The user can run this command themselves, or you ask to run this one command outside the sandbox.");
    const places = new Set(SECRET_READ_PLACES.map((p) => p.path)), offered = new Set([...CONNECTORS.filter((c) => c.heldBack === undefined).map((c) => c.id), ...MAC_PARTS.map((p) => p.id), "github", "slack", "google", "aws", "google-cloud"]);
    for (const [place, s] of Object.entries(SIGN_INS)) expect([place, places.has(place), s.service === undefined || offered.has(s.service)]).toEqual([place, true, true]);
    expect(wayTo("apple-mail", BOT)).toBeUndefined();
    expect(wayTo("gitlab", BOT)).toContain('id "gitlab"');
  });
});

test("a page of a service MOSS connects that answers 401, 403 or 404 may be a private one; another site's, or one that was read, gets no line", () => {
  expect(privatePageOf("https://github.com/someone/secret-plans answered 404 Not Found.")).toBe("github");
  expect(privatePageOf("Saved one page.\nhttps://api.github.com/repos/a/b answered 403 rate limited.")).toBe("github");
  for (const other of ["https://example.com/x answered 404 Not Found.", "https://notgithub.com/x answered 404.", "https://github.com/a/b\nSaved as a.md", "https://github.com/a answered 500."]) expect(privatePageOf(other)).toBeUndefined();
  expect(privatePageLine("github", BOT)).toStartWith("moss: a private page answers like this too, and WebFetch sees only what anyone can. If it is the user's own: MOSS connects GitHub itself: propose it now with Suggest");
});
