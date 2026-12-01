// The user's secret places (`SECRET_READ_PLACES`, the coordinator's ruling of November 11): a bot's Read, Grep and
// Glob never read one, by any path (a link from its own folder, a case variant, a place that is itself a link), and
// are refused with no card at every level; a search from above runs, skips them and says how many it skipped, naming
// no path in them; a link inside a place that points out is judged where it points. The refusal names the class only.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Level, Os } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { botApprovalCheck } from "../../src/approvals/bot-check";
import { autoRunEntries, CREDENTIAL_FILES, NUGET_CONFIG_SPELLINGS, nugetConfigSpellings, registerSecretCondition, SECRET_READ_PLACES, secretReadPlaces } from "../../src/contracts/fence";
import { nugetConfigHoldsCredentials } from "../../src/fence/nuget-config";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MossFence } from "../../src/fence/fence";
import { forgetPlaces, secretPlaceOf, secretPlacesUnder, SKIPPED_NOTE } from "../../src/fence/secret-reads";
import { claudeCodeOptions, codexProfile, writerDenials } from "../../src/agents/sandbox/writers";
import { withSecretsDenied } from "../../src/agents/memory";
import { CREDENTIAL_FILES as PLUGIN_CREDENTIAL_FILES } from "../../src/registry/plugin-fence";
import { botFileFence, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { fenceSearchOutput, fileToolFenceRefusal, UNCHECKED_SEARCH } from "../../src/runtime-sdk/turn-loop/file-fence";
import type { BotSessionContext } from "../../src/bots/service";

const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** One file per class, as a fake user's home holds them (no real home, no real Keychain). */
const SAMPLES: readonly { file: string; cls: string; os?: Os }[] = [
  { file: ".ssh/id_ed25519", cls: "SSH or GPG keys" },
  { file: ".gnupg/private-keys-v1.d/k.key", cls: "SSH or GPG keys" },
  { file: ".aws/credentials", cls: "cloud credentials" },
  { file: ".kube/config", cls: "cloud credentials" },
  { file: ".docker/config.json", cls: "cloud credentials" },
  { file: ".config/gh/hosts.yml", cls: "a developer tool's sign-in" },
  { file: ".netrc", cls: "a developer tool's sign-in" },
  { file: ".npmrc", cls: "a package registry's token" },
  { file: ".cargo/credentials.toml", cls: "a package registry's token" },
  { file: ".codex/auth.json", cls: "a coding agent's sign-in" },
  { file: ".claude/.credentials.json", cls: "a coding agent's sign-in" },
  { file: ".zsh_history", cls: "shell history" },
  { file: "Library/Keychains/login.keychain-db", cls: "the Keychain", os: "macos" },
  { file: "Library/Application Support/Google/Chrome/Default/Cookies", cls: "a browser's cookies and saved logins", os: "macos" },
  { file: "Library/Application Support/Firefox/Profiles/x/logins.json", cls: "a browser's cookies and saved logins", os: "macos" },
  { file: "Library/Application Support/1Password/data.sqlite", cls: "a password manager's store", os: "macos" },
  { file: "Library/Application Support/Slack/Cookies", cls: "an app's sign-in tokens", os: "macos" },
  { file: ".config/google-chrome/Default/Cookies", cls: "a browser's cookies and saved logins", os: "linux" },
  { file: ".pgpass", cls: "a developer tool's sign-in" },
  { file: ".vault-token", cls: "cloud credentials" },
  { file: ".m2/settings.xml", cls: "a package registry's token" },
  { file: "Library/Messages/chat.db", cls: "the user's mail and messages", os: "macos" },
  // The package managers' and tools' credential configs (lane PW, the coordinator's list), every system's place.
  { file: ".m2/settings-security.xml", cls: "a package registry's token" },
  { file: ".gradle/gradle.properties", cls: "a package registry's token" },
  { file: ".nuget/NuGet/NuGet.Config", cls: "a package registry's token" },
  { file: ".config/NuGet/NuGet.Config", cls: "a package registry's token" },
  { file: ".config/pip/pip.conf", cls: "a package registry's token" },
  { file: ".pip/pip.conf", cls: "a package registry's token" },
  { file: ".composer/auth.json", cls: "a package registry's token" },
  { file: ".gem/credentials", cls: "a package registry's token" },
  { file: ".terraformrc", cls: "cloud credentials" },
  { file: ".terraform.d/credentials.tfrc.json", cls: "cloud credentials" },
  { file: ".boto", cls: "cloud credentials" },
  { file: ".azure/msal_token_cache.json", cls: "cloud credentials" },
  { file: ".config/gcloud/credentials.db", cls: "cloud credentials" },
  { file: ".my.cnf", cls: "a developer tool's sign-in" },
  { file: "Library/Application Support/pip/pip.conf", cls: "a package registry's token", os: "macos" },
  { file: "AppData/Roaming/NuGet/NuGet.Config", cls: "a package registry's token", os: "windows" },
  { file: "AppData/Roaming/pip/pip.ini", cls: "a package registry's token", os: "windows" },
  { file: "AppData/Roaming/Composer/auth.json", cls: "a package registry's token", os: "windows" },
  { file: "AppData/Roaming/GitHub CLI/hosts.yml", cls: "a developer tool's sign-in", os: "windows" },
  { file: "AppData/Roaming/gcloud/credentials.db", cls: "cloud credentials", os: "windows" },
];
const samples = SAMPLES.filter((s) => s.os === undefined || s.os === os);
const CONTENT = "TOPSECRET-VALUE";

function world() {
  const user = realpathSync(mkdtempSync(join(tmpdir(), "lane-c-secrets-")));
  temps.push(user);
  const moss = join(user, ".moss");
  const scratch = join(moss, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  for (const s of samples) {
    mkdirSync(dirname(join(user, s.file)), { recursive: true });
    // A NuGet config holds its secret in one of NuGet's two credential elements (macOS and Linux deny it only then).
    writeFileSync(join(user, s.file), s.file.endsWith("NuGet.Config") ? `<configuration><packageSourceCredentials><f><add key="ClearTextPassword" value="${CONTENT}" /></f></packageSourceCredentials></configuration>` : CONTENT);
  }
  mkdirSync(join(user, "Projects", "app"), { recursive: true });
  writeFileSync(join(user, "Projects", "app", "notes.md"), "ordinary");
  // A link from the bot's own folder to a secret file, and one inside a secret place that points out of it.
  symlinkSync(join(user, ".aws", "credentials"), join(scratch, "creds"));
  symlinkSync(join(user, "Projects", "app", "notes.md"), join(user, ".ssh", "notes-link"));
  const ctx = {
    botId: "luna", sessionId: "s1", computer: "Studio", paths: { scratch, root: dirname(scratch) },
    caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "luna" },
  } as unknown as BotSessionContext;
  const fence = new MossFence({ home: user, mossHome: moss });
  const fileFence = botFileFence(fence, moss, os, user)(ctx);
  const refused = (name: string, input: Record<string, unknown>) => fileToolFenceRefusal(name, input, fileFence, scratch);
  return { user, moss, scratch, ctx, fence, fileFence, refused };
}

describe("the one list", () => {
  test("the plugin fence's credential files are the list's own (one list), and every entry is relative, with no wildcard", () => {
    expect(PLUGIN_CREDENTIAL_FILES).toBe(CREDENTIAL_FILES);
    for (const f of CREDENTIAL_FILES) expect(SECRET_READ_PLACES.some((p) => p.path === f)).toBe(true);
    for (const p of SECRET_READ_PLACES) {
      expect(p.path.startsWith("/") || p.path.includes("*") || p.path.includes("..")).toBe(false);
    }
    // git's own configs stay readable (git stops when its global config can't be read).
    for (const keep of [".gitconfig", ".config/git/config", ".config/git"]) expect(SECRET_READ_PLACES.some((p) => p.path === keep)).toBe(false);
    expect(secretReadPlaces("macos", "/Users/u").some((p) => p.path === "/Users/u/Library/Keychains")).toBe(true);
    expect(secretReadPlaces("linux", "/home/u").some((p) => p.path.includes("Library"))).toBe(false);
  });

  test("the package managers' and tools' credential configs, each system's spellings (lane PW): Maven, Gradle, NuGet, pip, Composer, RubyGems, Docker, kube, Terraform, pgpass, MySQL, gh, boto, Azure, gcloud", () => {
    const has = (o: Os, home: string, rel: string) => secretReadPlaces(o, home).some((p) => p.path === (o === "windows" ? `${home}\\${rel.replace(/\//g, "\\")}` : `${home}/${rel}`));
    for (const [o, home] of [["macos", "/Users/u"], ["linux", "/home/u"], ["windows", "C:\\Users\\u"]] as const) {
      // NuGet's user config: always on Windows; on macOS and Linux only when it holds a credential (no file here: none).
      for (const rel of [".nuget/NuGet/NuGet.Config", ".config/NuGet/NuGet.Config"]) expect([o, rel, has(o, home, rel)]).toEqual([o, rel, o === "windows"]);
      for (const rel of [".m2/settings.xml", ".m2/settings-security.xml", ".gradle/gradle.properties",
        ".pip/pip.conf", ".config/pip/pip.conf", ".composer/auth.json", ".gem/credentials", ".docker/config.json", ".kube", ".terraformrc",
        ".terraform.d/credentials.tfrc.json", ".pgpass", ".my.cnf", ".config/gh", ".boto", ".azure", ".config/gcloud"]) expect([o, rel, has(o, home, rel)]).toEqual([o, rel, true]);
    }
    expect(has("macos", "/Users/u", "Library/Application Support/pip/pip.conf")).toBe(true);
    for (const rel of ["AppData/Roaming/NuGet/NuGet.Config", "AppData/Roaming/pip/pip.ini", "pip/pip.ini", "AppData/Roaming/Composer/auth.json", "AppData/Roaming/GitHub CLI", "AppData/Roaming/gcloud", "AppData/Roaming/terraform.rc", "AppData/Roaming/postgresql/pgpass.conf"]) {
      expect([rel, has("windows", "C:\\Users\\u", rel)]).toEqual([rel, true]);
      expect(has("linux", "/home/u", rel)).toBe(false);
    }
    // Left readable on purpose: cargo's config (cargo needs it; a token there is the deprecated form).
    expect(has("linux", "/home/u", ".cargo/config.toml")).toBe(false);
  });
});

describe("NuGet's user config on macOS and Linux: always write-held, read-denied when it holds a credential", () => {
  test("every spelling is on the run-later list (a command never writes it), whatever it holds (the security reviewer's blocker 2)", () => {
    for (const os of ["macos", "linux"] as const) {
      const entries = autoRunEntries(os, "/h");
      for (const rel of nugetConfigSpellings(os)) {
        const e = entries.find((x) => x.path === join("/h", ...rel.split("/")));
        expect([os, rel, e?.file]).toEqual([os, rel, /\.config$/i.test(rel)]);
      }
    }
    expect(NUGET_CONFIG_SPELLINGS).toEqual(expect.arrayContaining([".nuget/NuGet/NuGet.Config", ".config/NuGet/NuGet.Config", ".nuget/NuGet/nuget.config", ".nuget/config"]));
    // Where the file system folds case (macOS, Windows) the lowercase spelling IS NuGet.Config: listed once, never twice,
    // and no fenced item or secret place differs from another only by case there.
    for (const os of ["macos", "windows"] as const) {
      expect(nugetConfigSpellings(os)).not.toContain(".nuget/NuGet/nuget.config");
      for (const paths of [autoRunEntries(os, "/h").map((e) => e.path), secretReadPlaces(os, "/h").map((x) => x.path)]) {
        const folded = paths.map((p) => p.toLowerCase());
        expect([os, folded.filter((p, i) => folded.indexOf(p) !== i)]).toEqual([os, []]);
      }
    }
  });

  test("no file, the SDK's default file, each credential element, an unreadable file, a huge file", () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), "lane-pw-nuget-")));
    temps.push(d);
    const f = join(d, "NuGet.Config");
    expect(nugetConfigHoldsCredentials(f)).toBe(false);
    // What the .NET SDK writes at first run.
    writeFileSync(f, `<?xml version="1.0" encoding="utf-8"?>\n<configuration>\n  <packageSources>\n    <add key="nuget.org" value="https://api.nuget.org/v3/index.json" protocolVersion="3" />\n  </packageSources>\n</configuration>\n`);
    expect(nugetConfigHoldsCredentials(f)).toBe(false);
    writeFileSync(f, `<configuration><packageSourceCredentials><Feed><add key="Username" value="u" /><add key="ClearTextPassword" value="p" /></Feed></packageSourceCredentials></configuration>`);
    expect(nugetConfigHoldsCredentials(f)).toBe(true);
    writeFileSync(f, `<configuration><apikeys><add key="https://x/v3" value="k" /></apikeys></configuration>`);
    expect(nugetConfigHoldsCredentials(f)).toBe(true);
    // The raw text, case-insensitively (the security reviewer's refinement): a password key alone, a proxy password, a
    // feed URL with a user and password; a URL with an @ only after its path is not one.
    for (const [text, holds] of [
      [`<add key="CLEARTEXTPASSWORD" value="p" />`, true], [`<add key="http_proxy.password" value="p" />`, true],
      [`<add key="feed" value="https://user:pw@feed.example/v3/index.json" />`, true], [`<add key="feed" value="https://feed.example/v3/@scope/index.json" />`, false],
    ] as const) { writeFileSync(f, `<configuration>${text}</configuration>`); expect([text, nugetConfigHoldsCredentials(f)]).toEqual([text, holds]); }
    // Read again when it changes (its stamp), not from what was seen before.
    writeFileSync(f, "<configuration><packageSources /></configuration>");
    expect(nugetConfigHoldsCredentials(f)).toBe(false);
    writeFileSync(f, "<configuration><packageSources /><apikeys /></configuration>");
    expect(nugetConfigHoldsCredentials(f)).toBe(true);
    // A text the raw check can't read (the security reviewer's should-fix 5): UTF-16 either way, UTF-32, a NUL byte, all
    // fail closed; a UTF-8 byte-order mark is read as text.
    for (const [bytes, holds] of [
      [Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("<configuration />", "utf16le")]), true],
      [Buffer.from([0xfe, 0xff, 0x00, 0x3c]), true], [Buffer.from([0x00, 0x00, 0xfe, 0xff, 0, 0, 0, 0x3c]), true],
      [Buffer.from("<configuration>\u0000</configuration>"), true],
      [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("<configuration><packageSources /></configuration>")]), false],
    ] as const) { writeFileSync(f, bytes); expect([bytes.subarray(0, 4).toString("hex"), nugetConfigHoldsCredentials(f)]).toEqual([bytes.subarray(0, 4).toString("hex"), holds]); }
    // The check is set once: a later registration that would always answer "no credential" is refused.
    writeFileSync(f, `<configuration><apikeys><add key="x" value="k" /></apikeys></configuration>`);
    expect(registerSecretCondition("nuget-credentials", () => false)).toBe(false);
    const cfgHome = join(d, "h2");
    mkdirSync(join(cfgHome, ".nuget", "NuGet"), { recursive: true });
    writeFileSync(join(cfgHome, ".nuget", "NuGet", "NuGet.Config"), `<configuration><apikeys><add key="x" value="k" /></apikeys></configuration>`);
    expect(secretReadPlaces("linux", cfgHome).map((x) => x.path)).toContain(join(cfgHome, ".nuget", "NuGet", "NuGet.Config"));
    // Huge: fails closed without reading it.
    writeFileSync(f, `<configuration>${" ".repeat(1_100_000)}</configuration>`);
    expect(nugetConfigHoldsCredentials(f)).toBe(true);
    // Not a plain file (a folder by that name): fails closed.
    rmSync(f);
    mkdirSync(f);
    expect(nugetConfigHoldsCredentials(f)).toBe(true);
    rmSync(f, { recursive: true });
    // Unreadable by the engine (POSIX: the owner's own mode bits; skipped where the test runs as root, which reads anyway).
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      writeFileSync(f, "<configuration />");
      chmodSync(f, 0o000);
      try { expect(nugetConfigHoldsCredentials(f)).toBe(true); } finally { chmodSync(f, 0o600); }
    }
    // Applied where the list is: denied for Linux with a credential, not with the SDK's file.
    const home = join(d, "home");
    mkdirSync(join(home, ".nuget", "NuGet"), { recursive: true });
    const cfg = join(home, ".nuget", "NuGet", "NuGet.Config");
    writeFileSync(cfg, "<configuration><packageSources /></configuration>");
    expect(secretReadPlaces("linux", home).some((p) => p.path === cfg)).toBe(false);
    writeFileSync(cfg, "<configuration><apikeys /></configuration>");
    expect(secretReadPlaces("linux", home).some((p) => p.path === cfg)).toBe(true);
  });
});

describe("a bot's Read, Grep and Glob (the driver's file fence)", () => {
  test("every class is refused by its path, with the class named, the user's way out said, and nothing of the file", () => {
    const w = world();
    for (const s of samples) {
      const why = w.refused("Read", { file_path: join(w.user, s.file) });
      expect([s.file, why]).toEqual([s.file, expect.stringContaining(`holds ${s.cls}`)]);
      expect(why).toContain("paste the value");
      expect(why).not.toContain(CONTENT);
    }
  });

  test("through a link from the bot's own folder, as a case variant, and through a place that is itself a link", () => {
    const w = world();
    expect(w.refused("Read", { file_path: join(w.scratch, "creds") })).toContain("cloud credentials");
    expect(w.refused("Read", { file_path: "creds" })).toContain("cloud credentials");
    if (os === "macos") expect(w.refused("Read", { file_path: join(w.user, ".AWS", "credentials") })).toContain("cloud credentials");
    // `~/.gnupg` moved into a dotfiles folder and linked back: what is there is the place's, by either path.
    const dot = join(w.user, "dotfiles", "gnupg");
    mkdirSync(dot, { recursive: true });
    writeFileSync(join(dot, "secring.gpg"), CONTENT);
    rmSync(join(w.user, ".gnupg"), { recursive: true, force: true });
    symlinkSync(dot, join(w.user, ".gnupg"));
    forgetPlaces();
    expect(w.refused("Read", { file_path: join(w.user, ".gnupg", "secring.gpg") })).toContain("SSH or GPG keys");
    expect(w.refused("Read", { file_path: join(dot, "secring.gpg") })).toContain("SSH or GPG keys");
  });

  test("a link inside a secret place that points out of it is judged where it points: readable", () => {
    const w = world();
    expect(w.refused("Read", { file_path: join(w.user, ".ssh", "notes-link") })).toBeUndefined();
    expect(w.refused("Read", { file_path: join(w.user, "Projects", "app", "notes.md") })).toBeUndefined();
  });

  test("a search inside a place, or whose pattern starts in one, is refused; one from above runs", () => {
    const w = world();
    expect(w.refused("Grep", { pattern: "x", path: join(w.user, ".aws") })).toContain("cloud credentials");
    expect(w.refused("Glob", { pattern: `${w.user}/.ssh/*` })).toContain("SSH or GPG keys");
    expect(w.refused("Grep", { pattern: "x", path: w.user, glob: `${w.user}/.aws/*` })).toContain("cloud credentials");
    expect(w.refused("Grep", { pattern: "x", path: w.user })).toBeUndefined();
    expect(w.refused("Glob", { pattern: "**/*", path: w.user })).toBeUndefined();
  });

  test("a search from above: hits in secret places dropped, and a note says some places were skipped, naming none and no count", () => {
    const w = world();
    const own = join(w.user, "Projects", "app", "notes.md");
    const creds = join(w.user, ".aws", "credentials");
    expect(secretPlacesUnder(w.user, { userHome: w.user, os, cwd: w.scratch })).toBe(true);
    const glob = fenceSearchOutput("Glob", [own, creds, join(w.scratch, "creds")].join("\n"), w.fileFence, w.scratch, { pattern: "**/*", path: w.user })!;
    expect(glob.split("\n")).toEqual([own, SKIPPED_NOTE]);
    expect(SKIPPED_NOTE).not.toMatch(/\d/);
    const grep = fenceSearchOutput("Grep", JSON.stringify({ mode: "content", content: [{ file: own, text: "ordinary" }, { file: creds, text: CONTENT }] }), w.fileFence, w.scratch, { pattern: "x", path: w.user })!;
    expect(grep).not.toContain(CONTENT);
    const parsed = JSON.parse(grep) as { content: unknown[]; note: string };
    expect(parsed.content).toEqual([{ file: own, text: "ordinary" }]);
    expect(parsed.note).toBe(SKIPPED_NOTE);
    for (const out of [glob, parsed.note]) expect(out.includes("/.aws") || out.includes("/.ssh") || out.includes("Keychains")).toBe(false);
    // A search of a folder that holds none: no note, nothing changed.
    expect(fenceSearchOutput("Glob", own, w.fileFence, w.scratch, { pattern: "**/*", path: join(w.user, "Projects") })).toBeUndefined();
  });

  test("a hit is judged against the search's own folder (a relative Glob line, a Grep file under `path`), never the session's", () => {
    const w = world();
    // From the home: `.aws/credentials` relative to the search's path is the secret file, whatever the session's folder.
    expect(fenceSearchOutput("Glob", [".aws/credentials", "Projects/app/notes.md"].join("\n"), w.fileFence, w.scratch, { pattern: "**/*", path: w.user }))
      .toBe(["Projects/app/notes.md", SKIPPED_NOTE].join("\n"));
    const grep = JSON.parse(fenceSearchOutput("Grep", JSON.stringify({ mode: "files_with_matches", files: [".aws/credentials", "Projects/app/notes.md"] }), w.fileFence, w.scratch, { pattern: "x", path: w.user })!) as { files: string[] };
    expect(grep.files).toEqual(["Projects/app/notes.md"]);
  });

  test("a search result not in the runtime's form is replaced, never passed; the runtime's one-line error passes", () => {
    const w = world();
    const at = { pattern: "x", path: join(w.user, "Projects") };
    expect(fenceSearchOutput("Grep", `${join(w.user, ".aws", "credentials")}:1:${CONTENT}`, w.fileFence, w.scratch, at)).toBe(UNCHECKED_SEARCH);
    expect(fenceSearchOutput("Grep", JSON.stringify([{ file: "x" }]), w.fileFence, w.scratch, at)).toBe(UNCHECKED_SEARCH);
    expect(fenceSearchOutput("Grep", JSON.stringify({ mode: "content", text: CONTENT }), w.fileFence, w.scratch, at)).toBe(UNCHECKED_SEARCH);
    expect(fenceSearchOutput("Grep", { output: CONTENT }, w.fileFence, w.scratch, at)).toBe(UNCHECKED_SEARCH);
    expect(fenceSearchOutput("Glob", { output: CONTENT }, w.fileFence, w.scratch, at)).toBe(UNCHECKED_SEARCH);
    // A content row with no file is dropped.
    expect(JSON.parse(fenceSearchOutput("Grep", JSON.stringify({ mode: "content", content: [{ text: CONTENT }] }), w.fileFence, w.scratch, at)!).content).toEqual([]);
    expect(fenceSearchOutput("Grep", "Error: path not found: nowhere", w.fileFence, w.scratch, at)).toBeUndefined();
    expect(fenceSearchOutput("Glob", "Error: path is not a directory: x", w.fileFence, w.scratch, at)).toBeUndefined();
  });

  test("`~` and whitespace: judged as the runtime opens the path (trimmed, no `~` expansion) and with `~` expanded", () => {
    const w = world();
    expect(w.refused("Read", { file_path: "~/.aws/credentials" })).toContain("cloud credentials");
    expect(w.refused("Read", { file_path: ` ${join(w.user, ".aws", "credentials")} ` })).toContain("cloud credentials");
    expect(w.refused("Grep", { pattern: "x", path: "~/.ssh" })).toContain("SSH or GPG keys");
    expect(w.refused("Glob", { pattern: "*", path: " ~/.config/gh" })).toContain("a developer tool's sign-in");
    // A literal `~` folder in the session's own folder isn't the home: as the runtime opens it, it is the bot's own.
    expect(w.refused("Read", { file_path: "~x/.aws/credentials" })).toBeUndefined();
  });

  test("writes into a place are refused like reads: Write, Edit, NotebookEdit, with the same text", () => {
    const w = world();
    for (const [tool, input] of [
      ["Write", { file_path: join(w.user, ".aws", "config"), content: "x" }],
      ["Edit", { file_path: join(w.user, ".ssh", "id_ed25519"), old_string: "a", new_string: "b" }],
      ["NotebookEdit", { notebook_path: "~/.config/gh/n.ipynb", new_source: "x" }],
      ["Write", { file_path: join(w.scratch, "creds"), content: "x" }],
    ] as const) {
      const why = w.refused(tool, input);
      expect([tool, why]).toEqual([tool, expect.stringContaining("which bots never read or change")]);
      expect(why).toContain("paste the value");
    }
    expect(w.refused("Write", { file_path: join(w.user, "Projects", "app", "new.md"), content: "x" })).toBeUndefined();
  });

  test("secretPlaceOf: the place really reached decides, as written and as it really is", () => {
    const w = world();
    const o = { userHome: w.user, os, cwd: w.scratch };
    expect(secretPlaceOf(join(w.scratch, "creds"), o)).toBe("cloud credentials");
    expect(secretPlaceOf(join(w.user, ".ssh", "notes-link"), o)).toBeUndefined();
    // A file not there yet, in a place: the place's.
    expect(secretPlaceOf(join(w.user, ".aws", "new"), o)).toBe("cloud credentials");
  });
});

describe("the approvals (bot-check): refused with no card, at every level, for any tool that reads a path", () => {
  for (const level of ["ask-risky", "accept-edits", "automatic"] as Level[]) {
    test(`at ${level}`, async () => {
      const w = world();
      const broker = new MossApprovalBroker({ clock: new FakeClock(), levels: () => level, localComputer: "Studio", fence: () => w.fence });
      const check = botApprovalCheck(broker, { home: w.user, localComputer: "Studio", fence: w.fence, mossHome: w.moss, levelOf: () => level, commandsAlwaysCard: true })(w.ctx, () => "user");
      const call = (tool: string, input: Record<string, unknown>) => check(tool, input, { signal: new AbortController().signal, toolUseID: "t1", requestId: "r1" });
      for (const s of samples) {
        const d = await call("Read", { file_path: join(w.user, s.file) });
        expect([s.file, d?.behavior]).toEqual([s.file, "deny"]);
        expect((d as { message: string }).message).toContain(`holds ${s.cls}`);
      }
      expect((await call("Read", { file_path: join(w.scratch, "creds") }))?.behavior).toBe("deny");
      expect((await call("NotebookRead", { notebook_path: join(w.user, ".aws", "credentials") }))?.behavior).toBe("deny");
      expect((await call("Grep", { pattern: "x", path: join(w.user, ".config", "gh") }))?.behavior).toBe("deny");
      expect((await call("Read", { file_path: "~/.aws/credentials" }))?.behavior).toBe("deny");
      for (const [tool, input] of [
        ["Write", { file_path: join(w.user, ".aws", "config"), content: "x" }],
        ["Edit", { file_path: join(w.user, ".netrc"), old_string: "a", new_string: "b" }],
      ] as const) {
        const d = await call(tool, input);
        expect([tool, d?.behavior]).toEqual([tool, "deny"]);
        expect((d as { message: string }).message).toContain("never read or change");
      }
      expect(broker.cards()).toEqual([]);
      // An ordinary file reads as before.
      expect((await call("Read", { file_path: join(w.user, "Projects", "app", "notes.md") }))?.behavior).toBe("allow");
      expect((await call("Read", { file_path: join(w.user, ".ssh", "notes-link") }))?.behavior).toBe("allow");
    });
  }
});

describe("the sandboxes: the bot's (the driver's) and every agent's hold the places out", () => {
  test("the bot's: the host's sandbox gains the places in its denyRead, its own entries kept; none without a user's home", () => {
    const w = world();
    const s = withSecretReads({ enabled: true, filesystem: { denyRead: ["/x"], allowWrite: ["/w"] } }, { userHome: w.user, os });
    expect(s.filesystem?.denyRead).toContain("/x");
    expect(s.filesystem?.allowWrite).toEqual(["/w"]);
    for (const p of secretReadPlaces(os, w.user)) expect(s.filesystem?.denyRead).toContain(p.path);
    expect(withSecretReads(undefined, { userHome: w.user, os }).filesystem?.denyRead).toContain(join(w.user, ".aws"));
    expect(withSecretReads({ enabled: true }, undefined)).toEqual({ enabled: true });
  });

  test("an agent's policy (the manager's) and each writer's rendering deny every place for reads and writes", () => {
    const w = world();
    const policy = { denyRead: [w.moss], denyWrite: [w.moss], allowWrite: [join(w.user, "Projects")], network: "none", closedDoors: [] } as never;
    const withSecrets = withSecretsDenied(policy, w.user, os);
    expect(withSecrets.denyRead).toContain(join(w.user, ".aws"));
    expect(withSecrets.denyWrite).toContain(join(w.user, ".ssh"));
    expect(withSecretsDenied(policy, undefined, os)).toBe(policy);
    const ctx = { root: join(w.user, "Projects"), home: w.user, dir: join(w.user, "setup") };
    // The writers add them even to a policy that doesn't carry them.
    const d = writerDenials(policy, ctx);
    const aws = join(w.user, ".aws");
    expect(d.denyRead).toContain(aws);
    expect(d.denyWrite).toContain(aws);
    expect(codexProfile(policy, ctx).filesystem[aws]).toBe("deny");
    const claude = claudeCodeOptions(policy, ctx) as { sandbox: { filesystem: { denyRead: string[] } }; settings: { permissions: { deny: string[] } } } & Record<string, unknown>;
    expect(JSON.stringify(claude)).toContain(`"${aws}"`);
    expect(claude.sandbox.filesystem.denyRead).toContain(aws);
  });
});
