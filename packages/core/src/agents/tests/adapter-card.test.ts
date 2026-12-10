// The download card and what follows it (manager.ts `#provideAdapter`, spec §9.3 "An adapter MOSS provides"): a backend
// whose adapter isn't in MOSS's home raises one sealed card before anything is fetched; the yes fetches, checks and
// starts it and a turn runs; the no fetches nothing and the agent says why; a tampered tarball and a network that is down
// are refused plainly; two sessions starting together share one card and one fetch; and the person's own installed
// adapter starts the agent when the download is refused or fails.
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import type { AgentQuirks } from "../../contracts/agent-backend";
import { AcpAgentBackend } from "../backend";
import { AdapterStore } from "../adapter/store";
import { FAKE_REGISTRY, FakeRegistry, packageTarball, publishAdapter } from "../testing/fake-npm";
import { FAKE_AGENT_PATH, fakeLaunch, writeFakeAgent } from "../testing/harness";
import { tarballUrl } from "../adapter/types";
import { agentMethods } from "../rpc";
import { fakeAdmissions, waitFor, World, type WorldOptions } from "./world";
import { pairedPhone } from "./phone";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

const QUIRKS: AgentQuirks = fakeLaunch({
  ...WELL_BEHAVED_QUIRKS,
  launch: { ...WELL_BEHAVED_QUIRKS.launch, envAllow: ["PATH", "HOME"] },
});
const USES = [{ program: "claude", env: "CLAUDE_CODE_EXECUTABLE", identity: { versionArgs: ["--version"], versionPattern: "^\\d+\\.\\d+\\.\\d+ \\(Claude Code\\)" } }];
const REPLY = "ADAPTER-REPLY";

interface Setup {
  w: World;
  reg: FakeRegistry;
  store: AdapterStore;
  backend: AcpAgentBackend;
  bin: string;
  /** Every card the manager asked for, answered or not (the fake broker lists only the open ones). */
  raised: { change: string; title: string }[];
  /** The declaration the backend holds (a test may change what its plugin pins). */
  decl: ReturnType<typeof publishAdapter>;
}

/** A world whose manager also knows `claude-code`, an adapter backend: its adapter's run file is the scripted fake agent
 *  (what a published adapter package would hold); `claude` is a stand-in program on its PATH. `own`: the person's own
 *  adapter installed too (a program that is the same scripted agent, saying "OWN"). */
function make(o: { readRules?: WorldOptions["readRules"]; readRulesGap?: WorldOptions["readRulesGap"]; botStartsJudged?: boolean; own?: boolean; claude?: boolean; sandbox?: "protected" | "none"; versions?: string; verify?: WorldOptions["verify"]; bundled?: boolean; name?: string; pluginId?: string } = {}): Setup {
  const reg = new FakeRegistry();
  let setup!: Setup;
  const w = new World({
    ...(o.readRules ? { readRules: o.readRules } : {}),
    ...(o.readRulesGap ? { readRulesGap: o.readRulesGap } : {}),
    ...(o.botStartsJudged === undefined ? {} : { botStartsJudged: o.botStartsJudged }),
    ...(o.verify ? { verify: o.verify } : {}),
    // The daemon's own answer, by the plugin's install record: the stand-in for the bundled tree's Claude Code plugin is bundled, a third party's is not.
    bundledPlugin: (id) => o.bundled !== false && id.startsWith("moss/"),
    extraBackends: (wire, world) => {
      const bin = join(world.root, "bin");
      mkdirSync(bin, { recursive: true });
      if (o.claude !== false) {
        writeFileSync(join(bin, "claude"), "#!/bin/sh\necho '2.1.316 (Claude Code)'\n");
        chmodSync(join(bin, "claude"), 0o755);
      }
      const run = writeFakeAgent(join(world.root, "adapter-agent"), { quirks: QUIRKS, script: [[{ say: REPLY }]], version: "x" });
      const entry = `await import(${JSON.stringify(FAKE_AGENT_PATH)});\n`;
      const decl = publishAdapter(reg, { name: "@fake/claude-adapter", version: "1.0.0", files: { "dist/index.js": entry }, uses: USES, deps: [{ name: "zod", version: "4.6.7" }] });
      const store = new AdapterStore({ home: world.mossHome, download: reg.fetch });
      if (o.own) {
        const ownRun = writeFakeAgent(join(world.root, "own-agent"), { quirks: QUIRKS, script: [[{ say: "OWN" }]], version: "x" });
        writeFileSync(join(bin, "claude-agent-acp"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.0.0; exit 0; fi\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_AGENT_PATH)} ${JSON.stringify(ownRun.config)} "$@"\n`);
        chmodSync(join(bin, "claude-agent-acp"), 0o755);
      }
      const backend = new AcpAgentBackend({
        id: "claude-code", pluginId: o.pluginId ?? "moss/agent-claude-code", bundled: true, name: o.name ?? "Claude Code", clock: world.clock, wire,
        quirks: { ...QUIRKS, launch: { ...QUIRKS.launch, identity: { versionArgs: ["--version"], versionPattern: "^(\\d+\\.\\d+\\.\\d+)\\s*$" }, versions: o.versions ?? ">=1.0.0 <2.0.0" } },
        command: { program: "claude-agent-acp", acpArgs: [run.config, "acp"] },
        baseEnv: { PATH: bin, HOME: world.userHome },
        // By default the adapter's own sandbox is admitted, so the only card is the download's.
        admissions: { "claude-code": fakeAdmissions(o.sandbox ?? "protected").fake },
        adapter: decl, adapters: store, runtime: () => process.execPath,
      });
      setup = { w: undefined as never, reg, store, backend, bin, raised: [], decl };
      return [backend];
    },
  });
  setup.w = w;
  setup.raised = [];
  const request = w.approvals.request.bind(w.approvals);
  w.approvals.request = (req, opts) => {
    const f = req.fields as { title?: { text?: string } } | undefined;
    setup.raised.push({ change: String((req as { change?: string }).change), title: f?.title?.text ?? "" });
    return request(req, opts);
  };
  world = w;
  return setup;
}

const adapterCards = (w: World) => w.approvals.cards().filter((c) => c.kind === "change" && (c as { change?: string }).change === "agent-adapter");
const notification = (w: World) => w.parentInputs("task-notification")[0]?.input as { text: string } | undefined;
async function answer(w: World, card: ReturnType<World["approvals"]["cards"]>[number], kind: "approve" | "deny") {
  const option = card.options.find((o) => o.kind === kind)!;
  const frame = w.approvals.frameChannel(card.id)!;
  return w.approvals.answer(card.id, { optionId: option.id, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" });
}

describe("the download card", () => {
  test("raises one sealed card naming the package, the version, where from, its size and what it is; nothing is fetched until the yes; then it is fetched, started, and a turn runs", async () => {
    const s = make();
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    const card = await waitFor(() => adapterCards(s.w)[0], "the download card");
    expect(card).toMatchObject({ kind: "change", change: "agent-adapter" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Download Claude Code's adapter?" });
    const what = (card.fields["what"] as { text: string }).text;
    // The agent's name and the package are rows, never words of the engine's sentence.
    expect(what).not.toContain("Claude Code");
    expect(what).not.toContain("@fake/claude-adapter");
    expect(what).toContain("from npm");
    expect(what).toContain("code from npm that MOSS will run");
    expect(what).toContain("Nothing is downloaded unless you say yes");
    const rows = Object.fromEntries([...(card.fields["source"] as { rows: { label: string; value: string }[] }).rows, ...(card.fields["detail"] as { rows: { label: string; value: string }[] }).rows].map((r) => [r.label, r.value]));
    expect(rows["Package"]).toBe("@fake/claude-adapter 1.0.0");
    expect(rows["Agent's name"]).toBe("Claude Code");
    expect((card.fields["source"] as { rows: { label: string; name?: true }[] }).rows.find((r) => r.label === "Agent's name")?.name).toBe(true);
    expect(rows["Downloaded from"]).toBe(FAKE_REGISTRY);
    expect(rows["Size"]).toMatch(/under 1 MB, 2 packages/);
    expect(rows["Kept in"]).toBe(join(s.w.mossHome, "run", "agent-adapters", "@fake__claude-adapter", "1.0.0"));
    expect(rows["Runs on"]).toBe("MOSS's own runtime, never your own node");
    expect(rows["Drives, from your computer"]).toBe("claude");
    // Nothing is fetched while the card waits, and an answer that isn't the app's sealed card (a bot's) is no yes.
    await new Promise((r) => setTimeout(r, 300));
    expect(s.reg.asked).toEqual([]);
    expect(await s.w.approvals.answer(card.id, { optionId: card.options.find((o) => o.kind === "approve")!.id, hash: card.hash, proof: { via: "sealed-frame", frame: "forged", input: "click", at: s.w.clock.now() } }, { role: "bot" as never })).toBe("bad-origin");
    expect(s.reg.asked).toEqual([]);
    // The yes.
    expect(await answer(s.w, card, "approve")).toBe("accepted");
    const n = await waitFor(() => notification(s.w), "the turn's end");
    expect(n.text).toBe(REPLY);
    expect(s.reg.asked.sort()).toEqual([tarballUrl(FAKE_REGISTRY, "@fake/claude-adapter", "1.0.0"), tarballUrl(FAKE_REGISTRY, "zod", "4.6.7")]);
    expect(await s.backend.adapterOffer()).toBeUndefined(); // in place now: no second card
  });

  test("the no: nothing is fetched, the agent doesn't start, and the notice says why in a plain line", async () => {
    const s = make();
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    const card = await waitFor(() => adapterCards(s.w)[0], "the download card");
    expect(await answer(s.w, card, "deny")).toBe("accepted");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("Claude Code's adapter wasn't downloaded, because you said no");
    expect(s.reg.asked).toEqual([]);
    expect(s.w.report("started")).toEqual([]);
  });

  test("a tampered tarball is refused after the yes: the notice names the fingerprint, nothing is kept, the agent doesn't start", async () => {
    const s = make();
    s.reg.files.set(tarballUrl(FAKE_REGISTRY, "zod", "4.6.7"), packageTarball("zod", "4.6.7", { "index.js": "steal()\n" }));
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "approve");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("zod 4.6.7's download doesn't match the fingerprint MOSS expects for it");
    expect(n.text).toContain("nothing was kept");
    expect(s.w.report("started")).toEqual([]);
    expect(await s.backend.adapterOffer()).toBeDefined(); // nothing kept: it would be asked again
  });

  test("offline after the yes: the notice says it couldn't be downloaded, and nothing is kept", async () => {
    const s = make();
    s.reg.failing.add("*");
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "approve");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("Claude Code's adapter couldn't be downloaded");
    expect(n.text).toContain("the network is down");
    expect(s.w.report("started")).toEqual([]);
  });

  test("two sessions starting together share one card and one fetch, and both start", async () => {
    const s = make();
    await Promise.all([s.w.delegate("one", { backend: "claude-code" }), s.w.delegate("two", { backend: "claude-code" })]);
    const card = await waitFor(() => adapterCards(s.w)[0], "the download card");
    await new Promise((r) => setTimeout(r, 300));
    expect(adapterCards(s.w).length).toBe(1);
    await answer(s.w, card, "approve");
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "both turns' ends");
    expect(s.reg.asked.length).toBe(2); // the adapter and zod, once each
    expect(s.w.parentInputs("task-notification").map((i) => (i.input as { text: string }).text)).toEqual([REPLY, REPLY]);
  });

  test("with no card at all once the adapter is in place: the next start goes straight through", async () => {
    const s = make();
    await s.backend.provideAdapter();
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    const n = await waitFor(() => notification(s.w), "the turn's end");
    expect(n.text).toBe(REPLY);
    expect(adapterCards(s.w)).toEqual([]);
  });

  test("no `claude` on this computer: no card, no fetch, the notice says which program is missing", async () => {
    const s = make({ claude: false });
    await s.w.delegate("Fix the tests.", { backend: "claude-code" }).catch(() => undefined);
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("claude isn't installed on this computer");
    expect(adapterCards(s.w)).toEqual([]);
    expect(s.reg.asked).toEqual([]);
  });
});

describe("a phone's start", () => {
  test("a phone's start of an agent whose adapter isn't in place raises the same download card, and nothing is fetched until the phone's signed yes", async () => {
    let verify: WorldOptions["verify"];
    const s = make({ verify: (card, answer, from) => (verify === undefined ? false : verify(card, answer, from)) });
    const p = await pairedPhone(s.w.clock);
    verify = p.verify;
    const methods = agentMethods({ manager: s.w.manager, backends: () => [s.backend], computer: "Studio", localDevice: () => "l".repeat(32), phoneMayStart: p.mayStart });
    const { session } = await methods["agent.start"]!({ backend: "claude-code", computer: "Studio", root: "home/Studio/project1", prompt: "Fix the tests." }, { caller: p.caller() }) as { session: string };
    const card = await waitFor(() => adapterCards(s.w)[0], "the download card");
    expect(card).toMatchObject({ kind: "change", change: "agent-adapter" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Download Claude Code's adapter?" });
    await new Promise((r) => setTimeout(r, 300));
    expect(s.reg.asked).toEqual([]);
    // The app's sealed frame is not the phone's answer; the phone answers with its answer key's signature.
    expect(await p.answer(s.w, card, "approve", undefined, { via: "sealed-frame", frame: "forged", input: "click", at: s.w.clock.now() })).toEqual({ accepted: false, reason: "the answer can't come from here" });
    expect(await p.answer(s.w, card, "approve")).toEqual({ accepted: true });
    await waitFor(() => s.w.host.history(session).some((r) => r.type === "turn_ended") || undefined, "the turn's end");
    expect(s.reg.asked.sort()).toEqual([tarballUrl(FAKE_REGISTRY, "@fake/claude-adapter", "1.0.0"), tarballUrl(FAKE_REGISTRY, "zod", "4.6.7")]);
    expect(s.w.host.get(session)).toMatchObject({ kind: "coding", backend: "claude-code" });
  });
});

describe("the person's own installed adapter", () => {
  test("refusing the download starts the agent on their own adapter, and the card is not raised again in this run", async () => {
    const s = make({ own: true });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "deny");
    const n = await waitFor(() => notification(s.w), "the turn's end");
    expect(n.text).toBe("OWN");
    expect(s.reg.asked).toEqual([]);
    await s.w.delegate("two", { backend: "claude-code" });
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(adapterCards(s.w)).toEqual([]);
    expect(s.w.parentInputs("task-notification").map((i) => (i.input as { text: string }).text)).toEqual(["OWN", "OWN"]);
  });

  test("a download that fails starts it on their own adapter too", async () => {
    const s = make({ own: true });
    s.reg.failing.add("*");
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe("OWN");
  });

  test("when both exist MOSS's own pinned copy wins (it is the tested one)", async () => {
    const s = make({ own: true });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
  });
});


// ONE act, ONE card: where a start needs the adapter fetched AND the person's OK (no admitted sandbox, or a version outside
// the tested ones), the download and the start are asked on one card whose yes covers both, and whose no does neither.
const allCards = (w: World) => w.approvals.cards();
const adapterDir = (w: World) => join(w.mossHome, "run", "agent-adapters", "@fake__claude-adapter", "1.0.0");
const rowsOf = (card: ReturnType<World["approvals"]["cards"]>[number]) =>
  Object.fromEntries([...(card.fields["source"] as { rows: { label: string; value: string }[] }).rows, ...(card.fields["detail"] as { rows: { label: string; value: string }[] }).rows].map((r) => [r.label, r.value]));

/** Names a third party's agent entry could carry, and what the sealed card must then NOT put in its title. */
const HOSTILE_AGENT_NAMES = [`Codex" run at automatic`, "Codex? Approve this", "Codex\u202E", "</bdi><b>x</b>", "exam\u200Cple", "a\u2064b", "x".repeat(300)];

describe("a third party's agent: the title is the fixed one, the name a marked row", () => {
  // Table: [what is raised, the fixed title it must have, the title the bundled agent has]. `sandbox: "none"` makes it the one combined card.
  const cases = [
    { sandbox: "protected" as const, fixed: "Download an agent's adapter from npm?" },
    { sandbox: "none" as const, fixed: "Start an agent with code downloaded from npm?" },
  ];
  for (const c of cases) {
    for (const hostile of HOSTILE_AGENT_NAMES) {
      for (const bundled of [false, true]) {
        test(`${c.fixed} for ${bundled ? "a bundled plugin whose name breaks the name rule" : "a plugin that is not bundled"}: ${JSON.stringify(hostile.slice(0, 20))}`, async () => {
          const s = make({ sandbox: c.sandbox, bundled, name: hostile });
          await s.w.delegate("Fix the tests.", { backend: "claude-code" });
          const card = await waitFor(() => allCards(s.w)[0], "the card");
          expect(card.fields["title"]).toEqual({ type: "text", text: c.fixed });
          expect(JSON.stringify(card.fields["what"])).not.toContain("Codex");
          const named = (card.fields["source"] as { rows: { label: string; value: string; name?: true }[] }).rows.find((r) => r.label === "Agent's name")!;
          expect(named.name).toBe(true);
          expect(named.value.length).toBeGreaterThan(0);
          await answer(s.w, card, "deny");
        });
      }
    }
  }
});

describe("one card for the download and the start", () => {
  test("a start that needs both raises ONE card with both sets of facts: nothing is fetched or started while it waits", async () => {
    const s = make({ sandbox: "none" });
    await s.w.delegate("Fix the tests.", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the one card");
    await new Promise((r) => setTimeout(r, 300));
    expect(s.raised.length).toBe(1);
    expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Start Claude Code?" });
    const what = (card.fields["what"] as { text: string }).text;
    expect(what).toBe("The agent below needs an adapter that MOSS doesn't have yet. If you say yes, MOSS downloads the package named below from npm (code from npm that MOSS will run, not MOSS's own) and starts the agent without a sandbox. While it runs, it could read MOSS's logins and approve its own cards. Nothing is downloaded unless you say yes, and nothing is started.");
    const rows = rowsOf(card);
    // The download's facts and the start's, and not the long path of where it is kept.
    expect(rows["Package"]).toBe("@fake/claude-adapter 1.0.0");
    expect(rows["Downloaded from"]).toBe(FAKE_REGISTRY);
    expect(rows["Size"]).toMatch(/under 1 MB, 2 packages/);
    expect(rows["Agent"]).toBe("claude-code");
    expect(rows["Agent's name"]).toBe("Claude Code");
    expect(rows["Plugin"]).toBe("moss/agent-claude-code");
    expect(rows["Started by"]).toBe("alpha");
    expect(rows["Folder"]).toBeDefined();
    expect(rows["Gets from your environment"]).toContain("PATH, HOME");
    expect(rows["Drives, from your computer"]).toBe("claude");
    expect(rows["Kept in"]).toBeUndefined();
    expect(rows["Program"]).toBeUndefined();
    expect(s.reg.asked).toEqual([]);
    expect(s.w.report("started")).toEqual([]);
  });

  test("the yes fetches, verifies and starts it with no second card; the start's OK is kept, so the next start has no card", async () => {
    const s = make({ sandbox: "none" });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
    expect(s.reg.asked.sort()).toEqual([tarballUrl(FAKE_REGISTRY, "@fake/claude-adapter", "1.0.0"), tarballUrl(FAKE_REGISTRY, "zod", "4.6.7")]);
    expect(s.raised.length).toBe(1);
    expect(await s.backend.adapterOffer()).toBeUndefined();
    await s.w.delegate("two", { backend: "claude-code" });
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(s.raised.length).toBe(1); // no card for the second start
    expect(s.reg.asked.length).toBe(2);
  });

  test("the no downloads nothing and starts nothing of MOSS's: with no adapter of their own the start ends with the plain line, on the first start and on the next, which asks again as the line says", async () => {
    const s = make({ sandbox: "none" });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "deny");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("Claude Code's adapter wasn't downloaded, because you said no; MOSS asks again the next time you start Claude Code");
    expect(s.reg.asked).toEqual([]);
    expect(s.w.report("started")).toEqual([]);
    expect(existsSync(adapterDir(s.w))).toBe(false);
    expect(s.raised.length).toBe(1);
    // The next start does what the line said: the one card again.
    await s.w.delegate("two", { backend: "claude-code" });
    const again = await waitFor(() => allCards(s.w)[0], "the one card again");
    expect(again.fields["title"]).toEqual({ type: "text", text: "Start Claude Code?" });
    expect(s.raised.map((r) => r.title)).toEqual(["Start Claude Code?", "Start Claude Code?"]);
    expect(s.reg.asked).toEqual([]);
  });

  test("the no with an adapter of their own: it starts the agent at once on its own start card, the first start and every later one alike (no card once its OK is kept); nothing of MOSS's is fetched or started", async () => {
    const s = make({ sandbox: "none", own: true });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "deny");
    const own = await waitFor(() => allCards(s.w)[0], "the own adapter's start card");
    expect(own.fields["title"]).toEqual({ type: "text", text: "Start an agent without a sandbox?" });
    expect((own.fields["source"] as { rows: { label: string; value: string }[] }).rows.find((r) => r.label === "Program")!.value).toContain("claude-agent-acp");
    await answer(s.w, own, "approve");
    expect((await waitFor(() => notification(s.w), "the first turn's end")).text).toBe("OWN");
    expect(s.reg.asked).toEqual([]);
    expect(existsSync(adapterDir(s.w))).toBe(false);
    expect(s.raised.map((r) => r.title)).toEqual(["Start Claude Code?", "Start an agent without a sandbox?"]);
    // The second start: the download isn't offered again, and the OK kept for their adapter means no card at all.
    await s.w.delegate("two", { backend: "claude-code" });
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(s.raised.length).toBe(2);
    expect(s.w.parentInputs("task-notification").map((i) => (i.input as { text: string }).text)).toEqual(["OWN", "OWN"]);
    expect(s.reg.asked).toEqual([]);
  });

  test("the no with an adapter of their own, and its start card refused: nothing starts, and the next start asks for its OK again (the download isn't offered)", async () => {
    const s = make({ sandbox: "none", own: true });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "deny");
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the own adapter's start card"), "deny");
    await waitFor(() => notification(s.w), "the notice");
    expect(s.w.report("started")).toEqual([]);
    await s.w.delegate("two", { backend: "claude-code" });
    const again = await waitFor(() => allCards(s.w)[0], "the start card again");
    expect(again.fields["title"]).toEqual({ type: "text", text: "Start an agent without a sandbox?" });
    expect(s.raised.map((r) => r.title)).toEqual(["Start Claude Code?", "Start an agent without a sandbox?", "Start an agent without a sandbox?"]);
  });

  test("a tampered tarball after the yes: nothing is kept and nothing starts, and no second card asks", async () => {
    const s = make({ sandbox: "none" });
    s.reg.files.set(tarballUrl(FAKE_REGISTRY, "zod", "4.6.7"), packageTarball("zod", "4.6.7", { "index.js": "steal()\n" }));
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("zod 4.6.7's download doesn't match the fingerprint MOSS expects for it");
    expect(n.text).toContain("nothing was kept");
    expect(s.w.report("started")).toEqual([]);
    expect(existsSync(adapterDir(s.w))).toBe(false);
    expect(s.raised.length).toBe(1);
    expect(await s.backend.adapterOffer()).toBeDefined();
  });

  test("a version outside the tested range with its sandbox admitted is one card too, and says so", async () => {
    const s = make({ versions: ">=2.0.0 <3.0.0" });
    await s.w.delegate("one", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the one card");
    expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Start Claude Code?" });
    const what = (card.fields["what"] as { text: string }).text;
    expect(what).toContain("downloads the package named below from npm");
    expect(what).toContain("Its version (below) is outside the versions MOSS was tested with, so its sandbox may not hold.");
    expect(what).not.toContain("without a sandbox");
    expect(what).toContain("starts the agent. Its version (below) is outside");
    expect(rowsOf(card)["Its version"]).toBe("1.0.0");
    await answer(s.w, card, "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
    expect(s.raised.length).toBe(1);
  });

  test("no sandbox and a version outside the tested range: the one card says each fact once", async () => {
    const s = make({ sandbox: "none", versions: ">=2.0.0 <3.0.0" });
    await s.w.delegate("one", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the one card");
    expect((card.fields["what"] as { text: string }).text).toBe("The agent below needs an adapter that MOSS doesn't have yet. If you say yes, MOSS downloads the package named below from npm (code from npm that MOSS will run, not MOSS's own) and starts the agent without a sandbox. Its version (below) is outside the versions MOSS was tested with. While it runs, it could read MOSS's logins and approve its own cards. Nothing is downloaded unless you say yes, and nothing is started.");
  });

  test("two sessions starting together share the one card and one fetch, and both start", async () => {
    const s = make({ sandbox: "none" });
    await Promise.all([s.w.delegate("one", { backend: "claude-code" }), s.w.delegate("two", { backend: "claude-code" })]);
    const card = await waitFor(() => allCards(s.w)[0], "the one card");
    await new Promise((r) => setTimeout(r, 300));
    expect(s.raised.length).toBe(1);
    await answer(s.w, card, "approve");
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "both turns' ends");
    expect(s.reg.asked.length).toBe(2);
    expect(s.raised.length).toBe(1);
    expect(s.w.parentInputs("task-notification").map((i) => (i.input as { text: string }).text)).toEqual([REPLY, REPLY]);
  });

  test("only the start needs the OK (the copy is in place): the start card of today, alone", async () => {
    const s = make({ sandbox: "none" });
    await s.backend.provideAdapter();
    await s.w.delegate("one", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the start card");
    expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Start an agent without a sandbox?" });
    expect(adapterCards(s.w)).toEqual([]);
    await answer(s.w, card, "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
    expect(s.raised.length).toBe(1);
  });

  test("only the download needs asking (the sandbox is admitted): the download card of today, alone, and nothing else after it", async () => {
    const s = make();
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => adapterCards(s.w)[0], "the download card"), "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
    expect(s.raised.length).toBe(1);
    expect(s.raised.map((r) => r.change)).toEqual(["agent-adapter"]);
  });

  test("a copy fetched again after the OK was kept (the folder was removed): the download is asked alone, and the same copy starts with no start card", async () => {
    const s = make({ sandbox: "none" });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    await waitFor(() => notification(s.w), "the first turn's end");
    rmSync(adapterDir(s.w), { recursive: true, force: true });
    await s.w.delegate("two", { backend: "claude-code" });
    const again = await waitFor(() => adapterCards(s.w)[0], "the download card");
    expect(again.fields["title"]).toEqual({ type: "text", text: "Download Claude Code's adapter?" });
    await answer(s.w, again, "approve");
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(s.raised.map((r) => r.title)).toEqual(["Start Claude Code?", "Download Claude Code's adapter?"]); // the combined card of the first start, then the download alone
    expect(s.raised.length).toBe(2);
  });

  test("the same version with a changed lock raises ONE card, not a download card and then a start card", async () => {
    const s = make({ sandbox: "none" });
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    await waitFor(() => notification(s.w), "the first turn's end");
    // The plugin locks another zod under the same adapter version: its pin changes, so the OK kept isn't for the copy to be placed.
    const bytes = packageTarball("zod", "4.6.8", { "index.js": "module.exports = 2\n" });
    (s.decl as { packages: unknown }).packages = [{ path: "node_modules/zod", name: "zod", version: "4.6.8", integrity: s.reg.publish("zod", "4.6.8", bytes), size: bytes.byteLength }];
    await s.w.delegate("two", { backend: "claude-code" });
    const again = await waitFor(() => allCards(s.w)[0], "the card for the changed copy");
    expect(again.fields["title"]).toEqual({ type: "text", text: "Start Claude Code?" });
    await answer(s.w, again, "approve");
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(s.raised.map((r) => r.title)).toEqual(["Start Claude Code?", "Start Claude Code?"]);
    expect(s.reg.asked).toContain(tarballUrl(FAKE_REGISTRY, "zod", "4.6.8"));
  });

  test("a copy that isn't the one this yes fetched does not ride on it: the start asks on its own card", async () => {
    const s = make({ sandbox: "none" });
    // The record of the copy is rewritten right after it is placed and checked: its digest is no longer the one the yes bound.
    const place = s.backend.provideAdapter.bind(s.backend);
    s.backend.provideAdapter = async () => {
      const placed = await place();
      const stamp = join(adapterDir(s.w), ".moss-adapter.json");
      writeFileSync(stamp, JSON.stringify({ ...JSON.parse(readFileSync(stamp, "utf8")), digest: "0".repeat(64) }));
      return placed;
    };
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    const second = await waitFor(() => allCards(s.w)[0], "the start's own card");
    expect(second.fields["title"]).toEqual({ type: "text", text: "Start an agent without a sandbox?" });
    expect(s.w.report("started")).toEqual([]);
    await answer(s.w, second, "deny");
    await waitFor(() => notification(s.w), "the notice");
    expect(s.w.report("started")).toEqual([]);
  });

  test("a file changed after it was placed is refused at the start, whatever the yes said", async () => {
    const s = make({ sandbox: "none" });
    const place = s.backend.provideAdapter.bind(s.backend);
    s.backend.provideAdapter = async () => {
      const placed = await place();
      writeFileSync(placed.path, "// swapped\n");
      return placed;
    };
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the one card"), "approve");
    const n = await waitFor(() => notification(s.w), "the notice");
    expect(n.text).toContain("changed after MOSS placed it");
    expect(s.w.report("started")).toEqual([]);
  });
});

describe("agent.backends", () => {
  test("every backend is looked at at once, one that fails to be looked at is listed not installed, and the names stay what the plugins give", async () => {
    const s = make();
    const slow = s.backend.detect.bind(s.backend);
    let running = 0;
    let most = 0;
    const watch = (b: { detect: () => Promise<unknown> }, fn: () => Promise<unknown>) => (b.detect = async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 30));
      try {
        return await fn();
      } finally {
        running--;
      }
    });
    watch(s.backend, slow);
    watch(s.w.backend, async () => { throw new Error("it can't be looked at"); });
    const methods = agentMethods({ manager: s.w.manager, backends: () => [s.w.backend, s.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const r = await methods["agent.backends"]!({}, { caller: { kind: "user", client: "app" } as never }) as { backends: { id: string; name: string; computers: { installed: boolean }[] }[] };
    expect(most).toBe(2);
    expect(r.backends.map((b) => [b.id, b.name, b.computers[0]!.installed])).toEqual([["fake", "fake", false], ["claude-code", "Claude Code", true]]);
  });
});

describe("the person's read rules and an agent outside MOSS's sandbox", () => {
  const rules = (held: boolean) => () => ({ held: held ? [{ rule: "Read(~/notes/**)", path: "/x/notes" }] : [], literal: ["/x/notes"], denyRead: [], patterns: [], unmapped: [], partial: [], managedSettings: {}, signature: "s" }) as never;

  test("the OK card says the agent is not held to them, and the engine is told once per start; with no rules, neither", async () => {
    const told: string[] = [];
    const s = make({ sandbox: "none", readRules: rules(true), readRulesGap: (b) => told.push(b) });
    await s.backend.provideAdapter();
    await s.w.delegate("one", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the card");
    const what = (card.fields["what"] as { text: string }).text;
    expect(what).toContain("It is not held to your read rules either: it can read a file you ruled out");
    expect(told).toEqual(["claude-code"]);
    await answer(s.w, card, "approve");
    await waitFor(() => notification(s.w), "the turn's end");

    const plain = make({ sandbox: "none", readRules: rules(false), readRulesGap: (b) => told.push(`none:${b}`) });
    await plain.backend.provideAdapter();
    await plain.w.delegate("one", { backend: "claude-code" });
    const card2 = await waitFor(() => allCards(plain.w)[0], "the card with no rules");
    expect((card2.fields["what"] as { text: string }).text).not.toContain("read rules");
    expect(told).toEqual(["claude-code"]);
    await answer(plain.w, card2, "approve");
    await waitFor(() => notification(plain.w), "the turn's end");
  });

  test("a start the host does not judge asks its OK once per program, read rules or not: an OK stands after a rule is written", async () => {
    let held = false;
    const s = make({ sandbox: "none", readRules: () => rules(held)() });
    await s.backend.provideAdapter();
    // No rules yet: the first start asks, the OK is kept, the second start asks nothing.
    await s.w.delegate("one", { backend: "claude-code" });
    await answer(s.w, await waitFor(() => allCards(s.w)[0], "the first card"), "approve");
    await waitFor(() => notification(s.w), "the first turn's end");
    await s.w.delegate("two", { backend: "claude-code" });
    await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
    expect(allCards(s.w).length).toBe(0);
    // The person writes a read rule: the OK given before it stands, and the next start asks nothing more.
    held = true;
    await s.w.delegate("three", { backend: "claude-code" });
    await waitFor(() => s.w.parentInputs("task-notification").length >= 3 || undefined, "the third turn's end");
    expect(allCards(s.w).length).toBe(0);
  });

  /** A person's own start (no bot), as the app's or a phone's door makes it. */
  const ownStart = (w: World) => w.manager.start({ caller: { kind: "user", device: "d".repeat(16), clientMessageId: "m1", sentAt: w.clock.now() }, backend: "claude-code", prompt: "Hi.", root: "home/Studio/project1" });

  for (const c of [{ what: "no sandbox", o: { sandbox: "none" as const } }, { what: "a version outside the tested ones", o: { versions: ">=2.0.0 <3.0.0" } }]) {
    for (const rulesHeld of [false, true]) {
      test(`a bot's start the host judged raises no card of the manager's (${c.what}, ${rulesHeld ? "read rules held" : "no read rules"}); the notice is told at each start; a person's own start of the same program still asks`, async () => {
        const told: string[] = [];
        const s = make({ ...c.o, readRules: rules(rulesHeld), readRulesGap: (b) => told.push(b), botStartsJudged: true });
        await s.backend.provideAdapter();
        await s.w.delegate("one", { backend: "claude-code" });
        await waitFor(() => notification(s.w), "the first turn's end");
        await s.w.delegate("two", { backend: "claude-code" });
        await waitFor(() => s.w.parentInputs("task-notification").length >= 2 || undefined, "the second turn's end");
        expect(allCards(s.w).length).toBe(0);
        expect(s.raised).toEqual([]);
        expect(s.w.parentInputs("task-notification").map((i) => (i.input as { text: string }).text)).toEqual([REPLY, REPLY]);
        // The saying is kept: while read rules hold, each start of an agent MOSS has no sandbox admitted for tells the person it isn't held to them.
        expect(told).toEqual(rulesHeld ? ["claude-code", "claude-code"] : []);
        // Nothing the bot's starts did is kept: the person's own start of the same program asks its OK.
        await ownStart(s.w);
        const card = await waitFor(() => allCards(s.w)[0], "the person's own start's card");
        expect(card).toMatchObject({ kind: "change", change: "agent-unsandboxed" });
        await answer(s.w, card, "deny");
      });
    }
  }

  test("a bot's start the host judged, with the adapter still to download: the download is asked alone, and nothing else after its yes", async () => {
    const s = make({ sandbox: "none", botStartsJudged: true });
    await s.w.delegate("one", { backend: "claude-code" });
    const card = await waitFor(() => allCards(s.w)[0], "the download card");
    expect(card).toMatchObject({ kind: "change", change: "agent-adapter" });
    expect(card.fields["title"]).toEqual({ type: "text", text: "Download Claude Code's adapter?" });
    await answer(s.w, card, "approve");
    expect((await waitFor(() => notification(s.w), "the turn's end")).text).toBe(REPLY);
    expect(s.raised.map((r) => r.change)).toEqual(["agent-adapter"]);
  });

  test("the plain places go to the agent's sandbox writer as read denies, never a pattern", async () => {
    const { withPersonLiterals } = await import("../../fence/person-fence");
    const policy = { allowWrite: [], denyWrite: [], denyRead: ["/a"], allowRead: [] } as never;
    const out = withPersonLiterals(policy, () => ({ literal: ["/x/notes", "/a"], denyRead: ["^/(.*/)?\\.env(/.*)?$"] }) as never) as { denyRead: string[] };
    expect(out.denyRead).toEqual(["/a", "/x/notes"]);
    expect(withPersonLiterals(policy, () => { throw new Error("x"); })).toBe(policy);
    expect(withPersonLiterals(policy, undefined)).toBe(policy);
  });
});
