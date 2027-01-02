// P5 (the owner, 2026-11-15: "Yes, named on the card"): `host.outside` names programs of the user's run outside the
// plugin sandbox and folders of the user's read; the validator holds each to its form, a top-level plugin with a process
// of its own, and the OK card names every one with its warning.
import { expect, test } from "bun:test";
import { API_CALLS, containedToolsHold, describeOk, outsideFolderOk, outsideOkLines, outsideProgramOk, readOnlyReachesNetwork, validateManifest } from "../src/index";

const manifest = (host: Record<string, unknown>) => ({ manifest: 1, id: "reader", name: "Reader", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", ...host } });
const codes = (host: Record<string, unknown>, opts: Parameters<typeof validateManifest>[1] = { folderName: "reader" }) => validateManifest(manifest(host), opts).issues.filter((i) => i.severity === "error").map((i) => i.code);

test("a program is a name on the PATH or an absolute path; a folder is ~/… or an absolute path, never the whole home or disk", () => {
  for (const p of ["codex", "claude", "git", "python3.12", "/usr/local/bin/docker", "/Applications/Some App.app/Contents/MacOS/tool"]) expect([p, outsideProgramOk(p)]).toEqual([p, true]);
  for (const p of ["", "a b", "../x", "/usr/../bin/sh", "/", "./run", "-x", "/opt/bin/"]) expect([p, outsideProgramOk(p)]).toEqual([p, false]);
  for (const p of ["~/.codex", "~/.claude", "~/Library/Application Support/Thing", "/Volumes/Data/notes"]) expect([p, outsideFolderOk(p)]).toEqual([p, true]);
  for (const p of ["~", "~/", "/", "~/../x", "~/a/./b", "relative/path", "~user/x"]) expect([p, outsideFolderOk(p)]).toEqual([p, false]);
  // Never one of the disk's top folders, which hold every home (the reviewer's read 44: `/Users` opened the whole home),
  // and nothing of the system's own.
  for (const p of ["/Users", "/home", "/Volumes", "/private", "/Users/", "/System/Volumes/Data", "/System/Library/x", "/system/Volumes/Data", "/SYSTEM/x", "/sYsTeM/Library"]) expect([p, outsideFolderOk(p)]).toEqual([p, false]);
  for (const p of ["/opt/notes", "/Volumes/Data/notes"]) expect([p, outsideFolderOk(p)]).toEqual([p, true]);
});

test("the validator: valid lists pass and are reported; a bad entry, a child, or no process of its own is refused", () => {
  const good = validateManifest(manifest({ process: "own", outside: { programs: ["codex", "/usr/bin/true"], read: ["~/.codex"] } }), { folderName: "reader" });
  expect(good.issues.filter((i) => i.severity === "error")).toEqual([]);
  expect(good.outside).toEqual({ programs: ["codex", "/usr/bin/true"], read: ["~/.codex"], servers: [], spawns: [] });
  expect(codes({ process: "own", outside: { programs: ["a b"] } })).toEqual(["outside_program_invalid"]);
  expect(codes({ process: "own", outside: { read: ["~"] } })).toEqual(["outside_folder_invalid"]);
  expect(codes({ outside: { programs: ["codex"] } })).toEqual(["outside_own_process"]);
  const child = validateManifest({ manifest: 1, name: "Kid", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", process: "own", outside: { programs: ["codex"] } } }, { parent: { id: "acme", namespace: "acme" }, folderName: "kid" });
  expect(child.issues.filter((i) => i.severity === "error").map((i) => i.code)).toContain("outside_top_only");
  // A child of the app's own trees (the staged copy's `bundled`) may name them; a third-party tree's child still may not.
  const kid = { manifest: 1, name: "Kid", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", process: "own", outside: { programs: ["codex"] } } };
  const errors = (opts: Parameters<typeof validateManifest>[1]) => validateManifest(kid, opts).issues.filter((i) => i.severity === "error").map((i) => i.code);
  expect(errors({ parent: { id: "moss", namespace: "moss" }, folderName: "kid", bundled: true })).toEqual([]);
  expect(validateManifest(kid, { parent: { id: "moss", namespace: "moss" }, folderName: "kid", bundled: true }).outside.programs).toEqual(["codex"]);
  expect(errors({ parent: { id: "moss", namespace: "moss" }, folderName: "kid" })).toContain("outside_top_only");
  expect(errors({ parent: { id: "acme", namespace: "acme" }, folderName: "kid", bundled: false })).toContain("outside_top_only");
  // A file the build staged for the tree (`staged:<path>`): accepted like `download:` for the app's own plugins only.
  const staged = (programs: string[]) => ({ ...kid, host: { entry: "host/index.ts", process: "own", outside: { programs } } });
  const stagedErrors = (programs: string[], bundled: boolean) => validateManifest(staged(programs), { parent: { id: "moss", namespace: "moss" }, folderName: "kid", ...(bundled ? { bundled } : {}) }).issues.filter((i) => i.severity === "error").map((i) => i.code);
  expect(stagedErrors(["staged:bin/tool/tool", "staged:bin/tool/tool.exe"], true)).toEqual([]);
  expect(validateManifest(staged(["staged:bin/tool/tool"]), { parent: { id: "moss", namespace: "moss" }, folderName: "kid", bundled: true }).outside.programs).toEqual(["staged:bin/tool/tool"]);
  for (const bad of ["staged:", "staged:../tool", "staged:bin/../tool", "staged:/bin/tool", "staged:bin//tool", "staged:bin\\tool", "staged:C:/tool"]) expect([bad, stagedErrors([bad], true)]).toEqual([bad, ["staged_program_invalid"]]);
  expect(codes({ process: "own", outside: { programs: ["staged:bin/tool/tool"] } })).toEqual(["staged_program_bundled_only"]);
  expect(outsideOkLines({ programs: ["staged:bin/tool/tool"], read: [] })[0]).toContain("bin/tool/tool, which MOSS's build ships");
  // The other rules still hold for the bundled child: a process of its own.
  const shared = { ...kid, host: { entry: "host/index.ts", outside: { programs: ["codex"] } } };
  expect(validateManifest(shared, { parent: { id: "moss", namespace: "moss" }, folderName: "kid", bundled: true }).issues.map((i) => i.code)).toContain("outside_own_process");
  expect(validateManifest(manifest({ process: "own" }), { folderName: "reader" }).outside).toEqual({ programs: [], read: [], servers: [], spawns: [] });
});

test("the OK card names every program and folder with its warning; none when it names none", () => {
  const ok = describeOk(validateManifest(manifest({ process: "own", outside: { programs: ["codex", "claude"], read: ["~/.codex", "~/.claude"] } }), { folderName: "reader" }));
  // One line a program, saying the plugin chooses its arguments and it runs with the user's own access.
  for (const p of ["codex", "claude"]) expect(ok).toContain(`It runs this program of yours outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network): ${p}.`);
  expect(ok).toContain("It reads these folders of yours outside its sandbox: ~/.codex, ~/.claude.");
  expect(outsideOkLines({ programs: ["git"], read: [] })).toEqual(["It runs this program of yours outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network): git."]);
  expect(outsideOkLines({ programs: [], read: [] })).toEqual([]);
  expect(describeOk(validateManifest(manifest({ process: "own" }), { folderName: "reader" })).some((l) => l.includes("outside"))).toBe(false);
});

test("outside.run is a host half's call, granted by the manifest's list (no capability)", () => {
  expect(API_CALLS["outside.run"]).toEqual({ where: "host" });
});

test("a plugin that runs programs outside its sandbox has no tool that skips the card, and its card says they still ask", () => {
  const tools = { type: "host", tools: { status: "preload", show: "preload" }, readOnly: ["status"], contained: ["show"] };
  const m = (outside?: unknown) => ({ manifest: 1, id: "gitter", name: "Gitter", engines: { moss: "^1.0.0" }, host: { entry: "host/index.ts", process: "own", ...(outside === undefined ? {} : { outside }) }, contributes: { mcpServers: { git: tools } } });
  const plain = describeOk(validateManifest(m(), { folderName: "gitter" }));
  expect(plain.some((l) => l.includes("run without asking") || l.includes("runs without asking"))).toBe(true);
  const r = validateManifest(m({ programs: ["git"] }), { folderName: "gitter" });
  expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
  const ok = describeOk(r);
  expect(ok).toContain("Its server git says 2 tools need no asking, but this plugin runs programs of yours outside its sandbox, so they still ask before running.");
  expect(ok.some((l) => l.includes("without asking"))).toBe(false);
  // The rule the core's call-time checks read: a tree that runs programs outside reaches what they reach.
  const tree = { capabilities: [], wrappedNetwork: false, fenced: true };
  expect(readOnlyReachesNetwork({ type: "host" }, tree)).toBe(false);
  expect(readOnlyReachesNetwork({ type: "host" }, { ...tree, runsOutside: true })).toBe(true);
  expect(containedToolsHold({ type: "host" }, { ...tree, runsOutside: true })).toBe(false);
});

test("a drive-absolute Windows path is a program only when validating on Windows, and nothing looser; POSIX behaviour does not move", () => {
  const ok = ["C:\\Tools\\x.exe", "c:/Tools/x.exe", "D:\\Program Files\\Thing\\run", "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\clv-acc-1\\outside-bin\\acc-outside-cat"];
  for (const p of ok) {
    expect([p, "win32", outsideProgramOk(p, "win32")]).toEqual([p, "win32", true]);
    for (const os of ["darwin", "linux"]) expect([p, os, outsideProgramOk(p, os)]).toEqual([p, os, false]);
  }
  const refused = [
    "\\\\server\\share\\x.exe", "\\\\?\\C:\\x.exe", "\\\\.\\pipe\\x", "//server/share/x", // UNC and device paths
    "C:foo", "C:", "C:\\", "C:\\x\\", "C:\\x\\..\\y.exe", "C:\\x\\.\\y.exe", "C:\\x\\\\y.exe", // drive-relative, no file, dot segments, empty segment
    "C:\\x\\y.exe:stream", "C:\\x:y\\z.exe", // alternate data streams
    "C:\\x\\y.exe.", "C:\\x \\y.exe", "C:\\x\\y.exe ", // trailing dot or space in a segment
    "C:\\CON", "C:\\x\\nul.exe", "C:\\x\\COM1", "C:\\LPT9.txt", "C:\\x\\aux", // reserved device names
    "C:\\x\\a<b.exe", "C:\\x\\a|b", "C:\\x\\a?b", "C:\\x\\a*b", // characters Windows forbids
    "C:\\x\\a\u0001b", "C:\\x\u007f", // control characters
    "1:\\x", "CC:\\x", "\\x", // not a drive
  ];
  for (const p of refused) expect([p, outsideProgramOk(p, "win32")]).toEqual([p, false]);
  // Unchanged everywhere: bare names and POSIX absolute paths, on every OS.
  for (const os of ["win32", "darwin", "linux"]) {
    for (const p of ["codex", "git", "python3.12", "/usr/local/bin/docker", "/Applications/Some App.app/Contents/MacOS/tool"]) expect([p, os, outsideProgramOk(p, os)]).toEqual([p, os, true]);
    for (const p of ["", "a b", "../x", "/usr/../bin/sh", "/", "./run", "-x", "/opt/bin/"]) expect([p, os, outsideProgramOk(p, os)]).toEqual([p, os, false]);
  }
});

test("folders it writes: named one by one, on the host half and on a stdio server, in one warning line; a child, a shared folder or a server on the web names none", () => {
  const box = { type: "stdio", command: "bun", args: ["${plugin}/server.js"], outside: { write: ["~/.letters"] } };
  const m = (host: Record<string, unknown> | undefined, server?: Record<string, unknown>) => ({ manifest: 1, id: "letters", name: "Letters", engines: { moss: "^1.0.0" }, ...(host === undefined ? {} : { host: { entry: "host/index.ts", process: "own", ...host } }), ...(server === undefined ? {} : { contributes: { mcpServers: { box: server } } }) });
  const good = validateManifest(m({ outside: { write: ["~/.letters", "~/.mail"] } }, box), { folderName: "letters" });
  expect(good.issues.filter((i) => i.severity === "error")).toEqual([]);
  const lines = describeOk(good).filter((l) => l.includes("reads, changes and deletes"));
  expect(lines).toEqual(["Careful: it reads, changes and deletes what is in these folders of yours, outside its own: ~/.letters, ~/.mail."]);
  const refused = (raw: unknown, opts: Parameters<typeof validateManifest>[1] = { folderName: "letters" }) => validateManifest(raw, opts).issues.filter((i) => i.severity === "error").map((i) => i.code);
  for (const folder of ["~", "~/", "/", "~/Documents", "~/.ssh", "relative"]) expect([folder, refused(m({ outside: { write: [folder] } }))]).toEqual([folder, ["outside_write_invalid"]]);
  expect(refused(m(undefined, { ...box, outside: { write: ["~/Library"] } }))).toEqual(["outside_write_invalid"]);
  expect(refused({ ...m(undefined, box), id: undefined }, { parent: { id: "acme", namespace: "acme" }, folderName: "letters" })).toContain("outside_top_only");
  expect(refused(m(undefined, { type: "http", url: "https://example.com/mcp", outside: { write: ["~/.letters"] } })).length).toBeGreaterThan(0);
});

test("where it runs and one process for each session: on the plugin, on a server; `process` is a stdio server's alone; neither adds a line to the OK", () => {
  const m = (server: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ manifest: 1, id: "letters", name: "Letters", engines: { moss: "^1.0.0" }, ...more, contributes: { mcpServers: { box: server } } });
  const read = (raw: unknown) => validateManifest(raw, { folderName: "letters" }), errors = (raw: unknown) => read(raw).issues.filter((i) => i.severity === "error").map((i) => i.code);
  const plain = { type: "stdio", command: "bun" };
  expect(errors(m({ ...plain, place: "home", process: "session" }, { place: "attached" }))).toEqual([]);
  expect(describeOk(read(m({ ...plain, place: "home", process: "session" }, { place: "home" })))).toEqual(describeOk(read(m(plain))));
  expect(errors(m({ ...plain, place: "here" })).length).toBeGreaterThan(0);
  expect(errors(m({ type: "http", url: "https://example.com/mcp", process: "session" })).length).toBeGreaterThan(0);
});
