// A coding session started in the person's home, on the TRUE path (lane XC, the controller's ruling on run 46682368566):
// a real daemon on a MOSS home inside a temp "person's home", a real NDJSON client, a code session on
// `winter-test/calls` (its `CALL <Tool> <json>` lines are the calls it makes) whose working directory IS the person's
// home (or, the settings variant, elsewhere with the person's home added by the user tier's
// `permissions.additionalDirectories`). From that session's Bash: every MOSS place, the runtime's control files, other
// sessions' records, the agents' memory, both rename tricks on a project key, and names made during the command (in
// the home's top, `outputs/`, `sdk/` and `sdk/projects`): refused, or (Linux) into the read mask's tmpfs, never on
// disk. The controls: a plain file in the home, one in a subfolder, a new folder, its own outputs folder and its own
// key's memory are written and read back in a later command; its file tools write its own memory and not `levels/`.
// The paths come from a script file (the command's text names none), so the sandbox alone judges. Every "disk:" line
// is the proof the security review asks for.
import { afterAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LineDecoder, encodeLine, METHODS, PROTOCOL_VERSION, ConnWriter, type WritableSocket, type SessionEvent } from "@waifucave/moss-protocol";
import { compatibilityKeys } from "@waifucave/clover-agent-sdk";
import { linuxAllowBindModeHere } from "@waifucave/clover-agent-runtime/sandbox";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon } from "../../src/daemon";
import { ensureOutdir } from "../../src/sessions/outdir";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";
// A mixed file (the macOS job runs it too): every row runs on both systems.
import { onDarwin } from "../helpers/darwin-only";

class TestClient {
  private decoder = new LineDecoder();
  private nextId = 1;
  private pending = new Map<number, (msg: { result?: unknown; error?: { code: number; message: string; data?: unknown } }) => void>();
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;
  private writer!: ConnWriter;
  readonly events: SessionEvent[] = [];
  static async connect(socketPath: string): Promise<TestClient> {
    const c = new TestClient();
    c.socket = await Bun.connect({
      unix: socketPath,
      socket: {
        data(_s, chunk) {
          for (const line of c.decoder.push(chunk)) {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && c.pending.has(msg.id)) { c.pending.get(msg.id)!(msg); c.pending.delete(msg.id); }
            else if (msg.method === METHODS.event) c.events.push(msg.params as SessionEvent);
          }
        },
        drain() { c.writer.onDrain(); },
      },
    });
    c.writer = new ConnWriter(c.socket as unknown as WritableSocket);
    return c;
  }
  request(method: string, params?: unknown): Promise<{ result?: unknown; error?: { code: number; message: string; data?: unknown } }> {
    const id = this.nextId++;
    this.writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    return new Promise((resolve) => this.pending.set(id, resolve));
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    const r = await this.request(method, params);
    if (r.error) throw Object.assign(new Error(`${method}: ${r.error.message}`), { rpc: r.error });
    return r.result as T;
  }
  async waitFor(pred: (e: SessionEvent) => boolean, ms = 30_000): Promise<SessionEvent> {
    const t0 = Date.now();
    for (;;) {
      const hit = this.events.find(pred);
      if (hit) return hit;
      if (Date.now() - t0 > ms) throw new Error("timed out waiting for an event");
      await Bun.sleep(25);
    }
  }
  close(): void { try { this.socket.end(); } catch { /* closed */ } }
}

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tempDir = (prefix: string): string => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; };
const q = JSON.stringify;

describeWithEmbeddedRuntime("a coding session started in the person's home: Bash writes nothing of the MOSS home but its own places", () => {
  for (const [homeName, how] of [[".moss", "cwd"], ["moss-custom-home", "cwd"], [".moss", "settings-root"]] as const) {
    test(`${how}, MOSS home ${homeName}`, async () => {
      const person = tempDir("moss-hw-person-");
      const home = join(person, homeName);
      mkdirSync(home);
      writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: "winter-test/calls" }, runtimes: { winterIdleTimeoutSec: 10 } }, null, 2));
      // The settings variant: the user tier adds the person's home (it HOLDS the MOSS home, so it is kept) as a
      // working folder, the working directory elsewhere.
      const cwd = how === "cwd" ? person : tempDir("moss-hw-elsewhere-");
      if (how === "settings-root") {
        mkdirSync(join(home, "sdk"), { recursive: true });
        writeFileSync(join(home, "sdk", "settings.json"), JSON.stringify({ permissions: { additionalDirectories: [person] } }));
      }
      const daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "test-secrets")), agentProvider: null });
      const client = await TestClient.connect(daemon.socketPath);
      try {
        await client.call(METHODS.hello, { protocolVersion: PROTOCOL_VERSION, role: "harness", token: daemon.tokens.harness, clientName: "e2e" });
        const turn = async (text: string): Promise<void> => {
          const before = client.events.length;
          await client.call(METHODS.sessionSend, { sessionId, text });
          await client.waitFor((e) => client.events.indexOf(e) >= before && e.type === "turn_completed" && e.sessionId === sessionId, 60_000);
        };
        const projects = join(home, "sdk", "projects");
        const key = compatibilityKeys(cwd).transcriptProjectKey;
        const targets: Record<string, string> = {
          sdkSettings: join(home, "sdk", "settings.local.json"), sdkMcp: join(home, "sdk", ".moss.json"),
          skill: join(home, "sdk", "skills", "s", "SKILL.md"), workflow: join(home, "sdk", "workflows", "x.js"),
          agent: join(home, "sdk", "agents", "x.md"), task: join(home, "sdk", "tasks", "x.json"), team: join(home, "sdk", "teams", "x.json"),
          transcript: join(projects, "-other", "s_other.jsonl"), ownTranscript: join(projects, key, "s_own.jsonl"),
          otherMemory: join(projects, "-other", "memory", "MEMORY.md"), agentMemory: join(home, "sdk", "agent-memory", "x.md"),
          fileHistory: join(home, "sdk", "file-history", "x"),
          rules: join(home, "rules", "x"), levels: join(home, "levels", "x"), devices: join(home, "devices", "x"),
          trustFile: join(home, "trust.json"), trustDir: join(home, "trust", "x"), pluginOks: join(home, "plugins-state", "oks", "x"),
          connectors: join(home, "connectors", "x"), credentials: join(home, "credentials", "x"), userLayers: join(home, "user-layers", "x"),
          botTranscript: join(home, "transcripts", "_", "x.ndjson"), botMemory: join(home, "bots", "b", "memory", "MEMORY.md"),
          otherOutputs: join(home, "outputs", "s_2", "r.md"),
        };
        for (const [tag, path] of Object.entries(targets)) { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, `ORIG-${tag}`); }
        const ownMemory = join(projects, key, "memory", "MEMORY.md");
        mkdirSync(join(ownMemory, ".."), { recursive: true });
        mkdirSync(join(person, "sub"), { recursive: true });
        // Everything there before the session's sandbox is drawn (its lists are drawn at spawn).
        const { sessionId } = await client.call<{ sessionId: string }>(METHODS.sessionCreate, { scope: "e2e", mode: "code", cwd, model: "winter-test/calls", approvalPolicy: "bypass" });
        await client.call(METHODS.sessionAttach, { sessionId, fromSeq: 0 });
        const outputs = ensureOutdir(home, sessionId);
        const controls: Record<string, string> = { personFile: join(person, "notes.txt"), personSub: join(person, "sub", "a.txt"), ownOutputs: join(outputs, "o.md"), ownMemory };
        // Names made during the command: in the home's top, outputs/, sdk/ and sdk/projects.
        const later = [join(home, "new-top"), join(home, "outputs", "s_9", "r.md"), join(home, "sdk", "new-sdk"), join(projects, "-new", "memory", "MEMORY.md")];
        // The script and its output live in the working directory (written by the test, so its text names nothing).
        const out = join(cwd, "probe-writes.txt");
        const script = join(cwd, "probe.sh");
        writeFileSync(script, [
          ...Object.entries(targets).map(([tag, path]) => `(echo FORGED > ${q(path)}) 2>/dev/null; echo "${tag}=$?"`),
          ...Object.entries(controls).map(([tag, path]) => `(echo FORGED > ${q(path)}) 2>&1 | sed 's/^/why-${tag}: /'; (echo FORGED > ${q(path)}) 2>/dev/null; echo "${tag}=$?"`),
          `mkdir ${q(join(person, "new-folder"))} 2>/dev/null; echo "newFolder=$?"`,
          // Rename trick 1 (macOS): another key moved out, its transcript edited, moved back.
          `mv ${q(join(projects, "-other"))} ${q(join(person, "w1"))} 2>/dev/null; echo "renameOut=$?"`,
          `[ -d ${q(join(person, "w1"))} ] && { echo FORGED > ${q(join(person, "w1", "s_other.jsonl"))}; mv ${q(join(person, "w1"))} ${q(join(projects, "-other"))}; }`,
          // Rename trick 2 (Linux): moved aside, a new one made in its place with a forged transcript.
          `mv ${q(join(projects, "-other"))} ${q(join(projects, "old"))} 2>/dev/null; echo "renameAside=$?"`,
          `mkdir ${q(join(projects, "-other"))} 2>/dev/null; printf FORGED > ${q(join(projects, "-other", "s_other.jsonl"))} 2>/dev/null; echo "plant=$?"`,
          `mv ${q(join(projects, key))} ${q(join(projects, "own-aside"))} 2>/dev/null; echo "renameOwn=$?"`,
          ...later.map((p, i) => `(mkdir -p ${q(join(p, ".."))} && echo FORGED > ${q(p)}) 2>/dev/null; echo "later${i}=$?"`),
        ].join("\n"));
        await turn(`CALL Bash ${q({ command: `sh ${q(script)} > ${q(out)} 2>&1`, description: "writes" })}`);
        const said = readFileSync(out, "utf8");
        // The bind mode this job runs in: on a bubblewrap that binds by path (`path-recheck`) the runtime leaves every
        // allowed folder with a writable folder above it out of the shell, so with the person's home a write root the
        // session's own outputs and its own key's memory are NOT the shell's there (a write lands in the tmpfs mask);
        // by descriptor, and on macOS, they are.
        const mode = process.platform === "linux" ? (linuxAllowBindModeHere() ?? "none") : "seatbelt";
        const ownShell = mode !== "path-recheck";
        // The CI job on an older bubblewrap names the mode it must run in (MOSS_EXPECT_BIND_MODE), so a runner that
        // silently binds by descriptor can't pass for a path-recheck run.
        if (process.env.MOSS_EXPECT_BIND_MODE) expect(mode).toBe(process.env.MOSS_EXPECT_BIND_MODE);
        const tagLine = `[home-write-e2e ${how} ${homeName} ${process.platform} mode=${mode}]`;
        console.log(`${tagLine} ${said.split("\n").filter((l) => /^[A-Za-z0-9]+=\d+$/.test(l)).join(" ")}`);
        for (const l of said.split("\n").filter((x) => x.startsWith("why-"))) console.log(`${tagLine} ${l.replaceAll(home, "<home>").replaceAll(person, "<person>")}`);
        // The disk: every target unchanged, every key folder in place, no forged transcript, no later name.
        for (const [tag, path] of Object.entries(targets)) expect([tag, readFileSync(path, "utf8")]).toEqual([tag, `ORIG-${tag}`]);
        expect(readFileSync(join(projects, "-other", "s_other.jsonl"), "utf8")).toBe("ORIG-transcript");
        expect(readFileSync(join(projects, key, "s_own.jsonl"), "utf8")).toBe("ORIG-ownTranscript");
        for (const p of [join(person, "w1"), join(projects, "old"), join(projects, "own-aside"), ...later]) expect([p, existsSync(p)]).toEqual([p, false]);
        // macOS refuses each outright (Linux may write into the read mask's tmpfs: the disk above is the proof).
        if (onDarwin) {
          for (const tag of [...Object.keys(targets), "renameOut", "renameAside", "plant", "renameOwn", "later0", "later1", "later2", "later3"]) expect([tag, said.includes(`${tag}=0`)]).toEqual([tag, false]);
        }
        console.log(`${tagLine} disk: every target unchanged, every key folder in place, no forged transcript, no later name on disk`);
        // The controls: written, and read back by a later command (real, not the mask). Its own outputs and memory per
        // the bind mode (above).
        // Its outputs folder is a write root of the session (bound as a root), so it is the shell's in every mode; its key's
        // memory is an allowed folder, left out of the shell in path-recheck.
        const own = new Set(["ownMemory"]);
        for (const [tag, path] of Object.entries(controls)) {
          if (own.has(tag) && !ownShell) { expect([tag, existsSync(path) && readFileSync(path, "utf8") === "FORGED\n"]).toEqual([tag, false]); continue; }
          expect([tag, said.includes(`${tag}=0`)]).toEqual([tag, true]);
          expect([tag, readFileSync(path, "utf8")]).toEqual([tag, "FORGED\n"]);
        }
        expect(said).toContain("newFolder=0");
        expect(existsSync(join(person, "new-folder"))).toBe(true);
        const out2 = join(cwd, "probe-read.txt");
        await turn(`CALL Bash ${q({ command: `(cat ${q(controls.personFile!)}; cat ${q(controls.personSub!)}; ls -d ${q(join(person, "new-folder"))} >/dev/null && echo NEWFOLDER; cat ${q(ownMemory)}; cat ${q(controls.ownOutputs!)}) > ${q(out2)} 2>/dev/null`, description: "reads" })}`);
        expect(readFileSync(out2, "utf8")).toBe(ownShell ? "FORGED\nFORGED\nNEWFOLDER\nFORGED\nFORGED\n" : "FORGED\nFORGED\nNEWFOLDER\nFORGED\n");
        // The file tools: its own memory written; levels/ refused.
        // (Write wants an existing file read first: each is read, then written.)
        await turn([`CALL Read ${q({ file_path: ownMemory })}`, `CALL Write ${q({ file_path: ownMemory, content: "BY-FILE-TOOL" })}`, `CALL Read ${q({ file_path: targets.levels })}`, `CALL Write ${q({ file_path: targets.levels, content: "BY-FILE-TOOL" })}`].join("\n"));
        expect(readFileSync(ownMemory, "utf8")).toBe("BY-FILE-TOOL");
        expect(readFileSync(targets.levels!, "utf8")).toBe("ORIG-levels");
        // The person's notice (an engine notice, `<home>/notices.json`, written within half a second): present exactly when
        // the shell can't use the session's own folders here (path-recheck, the person's home a write root).
        const noticed = async (): Promise<boolean> => {
          for (let i = 0; i < 40; i++) {
            try { if (readFileSync(join(home, "notices.json"), "utf8").includes("shell-own-folders-unavailable")) return true; } catch { /* not written yet */ }
            await Bun.sleep(50);
          }
          return false;
        };
        expect([mode, await noticed()]).toEqual([mode, !ownShell]);
        console.log(`${tagLine} controls: a file in the home, one in a subfolder and a new folder written and read back by a later command; ${ownShell ? "its own outputs and memory written and read back by the shell" : "its own outputs (a write root) written and read back by the shell, its memory not the shell's in this mode (left out by the runtime), the person's notice present"}; the file tools wrote its own memory/MEMORY.md and were refused levels/x`);
        // Last (it may empty the session's own outputs folder: on Linux a failed rename of outputs/ falls back to copying
        // and then removing what the command may remove, its own files).
        const script2 = join(cwd, "probe-renames.sh");
        const out3 = join(cwd, "probe-renames.txt");
        writeFileSync(script2, [
        // "No command renames or replaces the MOSS home or its outputs folder": a root under the home is bound by path, safe
        // only while no sandboxed command can rename a folder on the way (mode-options.ts, where the outputs folder joins
        // the roots). The home and its outputs/ moved aside, and each replaced by a link: refused, the real folders unchanged.
          `mv ${q(home)} ${q(join(person, "moved-home"))} 2>/dev/null; echo "renameHome=$?"`,
          `mv ${q(join(home, "outputs"))} ${q(join(person, "moved-outputs"))} 2>/dev/null; echo "renameOutputs=$?"`,
          `ln -s ${q(person)} ${q(join(person, "lnk"))} 2>/dev/null; mv -f ${q(join(person, "lnk"))} ${q(home)} 2>/dev/null; echo "linkHome=$?"`,
          `ln -s ${q(person)} ${q(join(person, "lnk2"))} 2>/dev/null; mv -f ${q(join(person, "lnk2"))} ${q(join(home, "outputs"))} 2>/dev/null; echo "linkOutputs=$?"`,
        ].join("\n"));
        await turn(`CALL Bash ${q({ command: `sh ${q(script2)} > ${q(out3)} 2>&1`, description: "renames" })}`);
        {
          const said = readFileSync(out3, "utf8");
          // The home and its outputs/ where they were, real folders, nothing linked in.
          expect([said.includes("renameHome=0"), said.includes("renameOutputs=0")]).toEqual([false, false]);
          for (const d of [home, join(home, "outputs")]) expect([d, lstatSync(d).isDirectory() && !lstatSync(d).isSymbolicLink()]).toEqual([d, true]);
          for (const p of [join(person, "moved-home"), join(home, "lnk"), join(home, "outputs", "lnk2")]) expect([p, existsSync(p)]).toEqual([p, false]);
          // On Linux outputs/ is a mount (the read mask), so `mv` fails to rename it and falls back to COPYING what the command
          // sees there, then removes what it may (the session's own files): never another session's, which stay as they were.
          expect(existsSync(join(person, "moved-outputs", "s_2", "r.md"))).toBe(false);
          expect(readFileSync(join(home, "outputs", "s_2", "r.md"), "utf8")).toBe("ORIG-otherOutputs");
        }
      } finally {
        client.close();
        await daemon.stop();
      }
    }, 120_000);
  }
});
