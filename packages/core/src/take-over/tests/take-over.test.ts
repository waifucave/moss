// What another coding agent's settings give (`others.look`, `others.take`), from made-up folders in a temporary home.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TAKE_OVER_METHODS, type InstallSource, type Os } from "@waifucave/moss-protocol";
import { commandHoldsKey, addressHoldsKey } from "../keys";
import { installWrapped } from "../../registry/wrap";
import { TakeOver, takeOverMethods } from "../service";

const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });

/** Every made-up key and private word of these files holds this: it may come through nowhere. */
const PRIVATE = "PRIVATE-DUMMY";

function home(files: Record<string, string | object>, os?: Os) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-take-over-")));
  temps.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof body === "string" ? body : JSON.stringify(body));
  }
  const installed: { source: InstallSource; asks: boolean }[] = [];
  const reads: string[] = [];
  let own = "";
  const t = new TakeOver({
    ...(os === undefined ? {} : { os }), userHome: root, sdkHome: join(root, ".moss", "sdk"), wrapped: () => ["Already"], reads: () => reads,
    install: async (source, o) => { installed.push({ source, ...o }); return { card: `card_made${installed.length}` }; },
    instructions: async () => own, setInstructions: async (x) => { own = x; }, denyRead: async (r) => { reads.push(r); },
  });
  return { root, t, installed, reads, own: () => own };
}

const CLAUDE_JSON = {
  oauthAccount: { emailAddress: `${PRIVATE}@example.com` }, primaryApiKey: PRIVATE, userID: PRIVATE, history: [{ display: PRIVATE }],
  projects: { "/work/app": { history: [PRIVATE], mcpServers: { "of-a-project": { command: "npx", args: ["of-a-project"] } } } },
  mcpServers: {
    issues: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: `Bearer ${PRIVATE}`, "X-Team": PRIVATE } },
    files: { command: "npx", args: ["-y", "files-server", "~/notes"], env: { FILES_TOKEN: PRIVATE } },
    plain: { command: "uvx", args: ["plain-server"] },
    keyed: { command: "npx", args: ["keyed-server", "--api-key", PRIVATE] },
    helped: { type: "http", url: "https://help.example.com/mcp", headersHelper: `echo ${PRIVATE}` },
    old: { type: "sse", url: "https://old.example.com/sse" },
    filled: { command: "${HOME}/bin/server" },
  },
};

test("Claude Code: its connectors without their keys, its instructions, the read rules MOSS holds whole, its skills; nothing else of its files comes through", async () => {
  const s = home({
    ".claude.json": CLAUDE_JSON,
    ".claude/settings.json": { apiKeyHelper: PRIVATE, env: { SOME_KEY: PRIVATE }, permissions: { defaultMode: "acceptEdits", allow: ["Bash(npm test *)", "Edit"], ask: ["Bash(git push *)"], deny: ["Bash(rm *)", "Read(~/Private/**)", "Read(./.env)"] } },
    ".claude/CLAUDE.md": "# How I work\n\nShort answers.\n",
    ".claude/skills/notes/SKILL.md": "---\nname: notes\ndescription: Writes the notes for a release\n---\nDo it.",
    ".claude/skills/not-a-skill/readme.md": "x",
  });
  const found = await s.t.look();
  expect(JSON.stringify(found)).not.toContain(PRIVATE);
  expect(found.map((f) => f.agent)).toEqual(["claude-code"]);
  const { items, not, mode } = found[0]!;
  expect(items.map(({ id: _, ...i }) => i)).toEqual([
    { kind: "instructions", name: "Instructions, 3 lines", about: "# How I work" },
    { kind: "rule", name: "Never read ~/Private/**" },
    { kind: "connector", name: "issues", about: "https://mcp.example.com/mcp", asksForKey: true },
    { kind: "connector", name: "files", about: "npx -y files-server ~/notes", asksForKey: true },
    { kind: "connector", name: "plain", about: "uvx plain-server" },
    { kind: "skill", name: "notes", about: "Writes the notes for a release" },
  ]);
  // What refuses stands first, then what asks: nobody believes it still holds.
  expect(not.map((n) => [n.kind, n.what])).toEqual([
    ["deny", "Bash(rm *)"], ["deny", "Read(./.env)"], ["ask", "Bash(git push *)"], ["other", "2 rules that allow"], ["other", "keyed"], ["other", "helped"], ["other", "old"], ["other", "filled"],
  ]);
  expect(mode).toEqual({ was: "Accept edits", near: "accept-edits" });
  expect(s.installed).toEqual([]);
});

test("only what was ticked is taken: a connector and a skill as if added by hand, each on its own card, its keys left to be typed; nothing changes at the other agent", async () => {
  const s = home({ ".claude.json": CLAUDE_JSON, ".claude/CLAUDE.md": "Short answers.", ".claude/settings.json": { permissions: { deny: ["Read(~/Private/**)"] } }, ".claude/skills/notes/SKILL.md": "---\nname: notes\n---\nDo it." });
  const before = readFileSync(join(s.root, ".claude.json"), "utf8");
  const items = (await s.t.look())[0]!.items;
  const id = (name: string) => items.find((i) => i.name === name)!.id;
  const done = await s.t.take([id("issues"), id("notes"), id("Instructions, 1 line"), id("Never read ~/Private/**")]);
  expect(done.map((d) => [d.ok, d.card])).toEqual([[true, "card_made1"], [true, "card_made2"], [true, undefined], [true, undefined]]);
  expect(JSON.stringify([done, s.installed])).not.toContain(PRIVATE);
  expect(s.installed).toEqual([
    { source: { from: "wrap", kind: "mcp-config", value: JSON.stringify({ mcpServers: { issues: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${ask}", "X-Team": "${ask}" } } } }) }, asks: true },
    { source: { from: "wrap", kind: "skill-folder", value: join(s.root, ".claude/skills/notes") }, asks: false },
  ]);
  expect([s.own(), s.reads]).toEqual(["Short answers.\n", ["Read(~/Private/**)"]]);
  expect(readFileSync(join(s.root, ".claude.json"), "utf8")).toBe(before);
  // They are here now, and one that changed since it was shown isn't taken.
  const again = (await s.t.look())[0]!.items;
  expect(again.filter((i) => i.here).map((i) => i.kind)).toEqual(["instructions", "rule"]);
  writeFileSync(join(s.root, ".claude.json"), JSON.stringify({ mcpServers: { plain: { command: "uvx", args: ["another-server"] } } }));
  expect(await s.t.take([id("plain")])).toEqual([{ id: id("plain"), ok: false, why: "It changed since you looked. Look again." }]);
});

test("a read rule that names a place is offered on every system; a pattern only where bots' commands are held to it everywhere", async () => {
  const settings = { permissions: { deny: ["Read(~/Private/**)", "Read(~/notes/*.key)"] } };
  const names = async (os: Os) => { const [f] = await home({ ".claude/settings.json": settings }, os).t.look(); return [f!.items.map((i) => i.name), f!.not.map((n) => n.what)]; };
  expect(await names("macos")).toEqual([["Never read ~/Private/**", "Never read ~/notes/*.key"], []]);
  expect(await names("linux")).toEqual([["Never read ~/Private/**"], ["Read(~/notes/*.key)"]]);
  expect((await names("windows"))[0]).toContain("Never read ~/Private/**");
});

test("the person's own instructions stay, and theirs come after them", async () => {
  const s = home({ ".codex/AGENTS.md": "Use tabs." });
  const it = (await s.t.look())[0]!.items[0]!;
  await s.t.take([it.id]);
  await s.t.take([it.id]);
  expect(s.own()).toBe("Use tabs.\n");
  const o = home({ ".codex/AGENTS.md": "Use tabs.", ".codex/AGENTS.override.md": "Use spaces." });
  expect((await o.t.look())[0]!.items[0]!.about).toBe("Use spaces.");
});

test("Codex: its connectors, its rules for commands as they are, and its mode as a suggestion", async () => {
  const s = home({
    ".codex/config.toml": `
approval_policy = "on-request"
sandbox_mode = "workspace-write"
[model_providers.x]
experimental_bearer_token = "${PRIVATE}"
[mcp_servers.docs]
url = "https://docs.example.com/mcp"
bearer_token_env_var = "DOCS_TOKEN"
[mcp_servers.build]
command = "node"
args = ["/opt/build/server.js"]
env_vars = ["BUILD_KEY"]
disabled_tools = ["deploy"]
[mcp_servers.build.env]
OTHER_KEY = "${PRIVATE}"
[mcp_servers.placed]
command = "node"
cwd = "/opt"
`,
    ".codex/rules/default.rules": `# prefix_rule(pattern = ["commented"], decision = "forbidden")
prefix_rule(pattern=["git", "push"], decision="forbidden", justification="ask first")
prefix_rule(pattern=["gh", "pr", ["view", "list"]], decision="prompt")
prefix_rule(pattern=["ls"])
prefix_rule(pattern=WORDS, decision="forbidden")
`,
    ".codex/auth.json": { tokens: PRIVATE },
    ".agents/skills/Already/SKILL.md": "---\nname: Already\n---\nx",
  });
  const [f] = await s.t.look();
  expect(JSON.stringify(f)).not.toContain(PRIVATE);
  expect(f!.items.map(({ id: _, ...i }) => i)).toEqual([
    { kind: "connector", name: "docs", about: "https://docs.example.com/mcp", asksForKey: true },
    { kind: "connector", name: "build", about: "node /opt/build/server.js", asksForKey: true },
    { kind: "skill", name: "Already", here: true },
  ]);
  expect(f!.not.map((n) => [n.kind, n.what])).toEqual([
    ["deny", "build: the tools Codex keeps from it"], ["deny", "git push"], ["deny", "1 rule of Codex"], ["ask", "gh pr view or list"], ["other", "placed"], ["other", "1 rule that allows"],
  ]);
  expect(f!.mode).toEqual({ was: "Write in the project", near: "accept-edits" });
});

test("OpenCode: both ways its file is written", async () => {
  const two = home({ ".config/opencode/opencode.jsonc": `{ // mine
    "providers": { "x": { "settings": { "apiKey": "${PRIVATE}" } } },
    "mcp": { "servers": { "notes": { "type": "local", "command": ["npx", "notes"], "environment": { "NOTES_KEY": "${PRIVATE}" } } } },
    "permissions": [{ "action": "shell", "resource": "git push *", "effect": "deny" }, { "action": "shell", "resource": "ls *", "effect": "allow" }],
  }` });
  const [a] = await two.t.look();
  expect(JSON.stringify(a)).not.toContain(PRIVATE);
  expect(a!.items.map(({ id: _, ...i }) => i)).toEqual([{ kind: "connector", name: "notes", about: "npx notes", asksForKey: true }]);
  expect(a!.not.map((n) => [n.kind, n.what])).toEqual([["deny", "shell: git push *"], ["other", "1 rule that allows"]]);
  const one = home({ ".config/opencode/opencode.json": { mcp: { far: { type: "remote", url: "https://far.example.com/mcp", enabled: true }, off: { enabled: false } }, permission: { bash: { "*": "ask", "rm *": "deny" }, edit: "allow" }, tools: { websearch: false } } });
  const [b] = await one.t.look();
  expect(b!.items.map((i) => i.name)).toEqual(["far"]);
  expect(b!.not.map((n) => [n.kind, n.what])).toEqual([["deny", "bash: rm *"], ["deny", "websearch"], ["ask", "bash"], ["other", "1 rule that allows"]]);
});

test("a file that can't be read says only that; a home without any of them finds nothing; a skill two agents share is listed once", async () => {
  const s = home({ ".claude.json": `{ "primaryApiKey": "${PRIVATE}", `, ".codex/config.toml": `token = "${PRIVATE}` });
  const found = await s.t.look();
  expect(JSON.stringify(found)).not.toContain(PRIVATE);
  expect(found.map((f) => f.not.map((n) => n.what))).toEqual([["Claude Code's connectors"], ["Codex's settings"]]);
  expect(await home({}).t.look()).toEqual([]);
  const shared = home({ ".agents/skills/one/SKILL.md": "---\nname: one\n---\nx" });
  mkdirSync(join(shared.root, ".claude/skills"), { recursive: true });
  symlinkSync(join(shared.root, ".agents/skills/one"), join(shared.root, ".claude/skills/one"));
  expect((await shared.t.look()).flatMap((f) => f.items.map((i) => [f.agent, i.name]))).toEqual([["claude-code", "one"]]);
});

test("a key in a command or an address is seen", () => {
  const long = "a1B2c3D4e5F6g7H8";
  for (const words of [["x", "--token", "abc"], ["x", "--api-key=abc"], ["docker", "run", "-e", "GITHUB_TOKEN=abc"], ["x", "--header", "Authorization: Bearer abc"], ["x", `https://a.example.com/s/${long}/mcp`], ["x", "postgres://me:abc@db.example.com/x"]]) expect([words, commandHoldsKey(words)]).toEqual([words, true]);
  for (const words of [["npx", "-y", "@scope/server-files", "~/notes"], ["docker", "run", "-i", "--rm", "-e", "GITHUB_TOKEN", "ghcr.io/acme/server"], ["x", "--port", "8080"], ["x", "https://mcp.example.com/v1/mcp"]]) expect([words, commandHoldsKey(words)]).toEqual([words, false]);
  expect([addressHoldsKey("https://a.example.com/mcp?api_key=abc"), addressHoldsKey("https://a.example.com/mcp?read_only=true")]).toEqual([true, false]);
});

test("only the person asks for it", async () => {
  const m = takeOverMethods(() => home({}).t);
  await expect(m[TAKE_OVER_METHODS.takeOverLook.name]!({}, { caller: { kind: "bot", bot: "alpha" } } as never)).rejects.toThrow();
});

test("a connector whose keys are asked for has their fields and stores none", async () => {
  const s = home({});
  const stored: unknown[] = [];
  const wrap = (value: object) => installWrapped({
    pluginsDir: join(s.root, "plugins"), stagingDir: join(s.root, "staging"), taken: () => false, kind: "mcp-config", by: "user", asks: true,
    value: JSON.stringify(value), secrets: { set: async (...a: unknown[]) => { stored.push(a); }, delete: async () => true } as never,
  });
  mkdirSync(join(s.root, "plugins"));
  const [made] = await wrap({ mcpServers: { issues: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${ask}" } } } });
  const manifest = JSON.parse(readFileSync(join(made!.folder, "moss.json"), "utf8"));
  expect(Object.values(manifest.contributes.mcpServers)).toEqual([{ type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${secret:header.Authorization}" } }]);
  expect(manifest.settings["header.Authorization"]).toMatchObject({ type: "secret" });
  expect(stored).toEqual([]);
  await expect(wrap({ mcpServers: { other: { command: "npx", env: { KEY: "a-value" } } } })).rejects.toThrow("holds none");
});
