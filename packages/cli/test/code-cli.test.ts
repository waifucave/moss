import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mossCall } from "@waifucave/moss-core";
import { makeV1CliCall } from "../src/v1-call";
import { parseCodeArgs, runCodeCommand, treeRootOf } from "../src/code-cli";

describe("moss code", () => {
  test("arguments", () => {
    expect(parseCodeArgs(["src", "--backend", "cursor", "-p", "fix it"])).toEqual({ kind: "ok", args: { folder: "src", backend: "cursor", prompt: "fix it" } });
    expect(parseCodeArgs(["--model"]).kind).toBe("usage");
    expect(parseCodeArgs(["a", "b", "--backend", "x"]).kind).toBe("usage");
    expect(parseCodeArgs(["--what", "x"]).kind).toBe("usage");
    expect(parseCodeArgs([]).kind).toBe("usage");
  });

  test("a local folder becomes its folder-tree path; one outside the home has none", () => {
    expect(treeRootOf(undefined, { cwd: "/Users/me/project1", home: "/Users/me", computer: "Studio" })).toEqual({ ok: true, root: "home/Studio/project1", computer: "Studio" });
    expect(treeRootOf("../x", { cwd: "/Users/me/project1", home: "/Users/me", computer: "Studio" })).toEqual({ ok: true, root: "home/Studio/x", computer: "Studio" });
    expect(treeRootOf("home/Desk/repo/", { cwd: "/", home: "/Users/me" })).toEqual({ ok: true, root: "home/Desk/repo", computer: "Desk" });
    expect(treeRootOf("/etc", { cwd: "/", home: "/Users/me", computer: "Studio" }).ok).toBe(false);
    expect(treeRootOf(".", { cwd: "/Users/me", home: "/Users/me" }).ok).toBe(false);
    expect(treeRootOf(".", { cwd: "/Users/me", home: "/Users/me", computer: "bad name" }).ok).toBe(false);
  });

  test("it asks the daemon for agent.start and says what started", async () => {
    const calls: [string, unknown][] = [];
    const lines: string[] = [];
    const code = await runCodeCommand(["--backend", "cursor", "--model", "m1"], {
      call: async (method, params) => (calls.push([method, params]), { session: "agent_abc" }),
      log: (l) => lines.push(l), error: (l) => lines.push(l), cwd: "/Users/me/project1", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" },
    });
    expect(code).toBe(0);
    expect(calls).toEqual([["agent.start", { backend: "cursor", computer: "Studio", root: "home/Studio/project1", model: "m1" }]]);
    expect(lines).toEqual(["Started coding session agent_abc (cursor) in home/Studio/project1."]);
    const failed = await runCodeCommand(["--backend", "cursor"], {
      call: async () => { throw new Error("no agent backend named cursor"); },
      log: () => {}, error: (l) => lines.push(l), cwd: "/Users/me", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" },
    });
    expect(failed).toBe(1);
    expect(lines.at(-1)).toBe("moss code: no agent backend named cursor");
  });
});

// `agent.start` is in the v1 method table only: `moss code` reaches it as a v1 `cli` client (hello at protocol version 1, then
// the request), checked against a stand-in socket that records what it is sent; no engine runs.
describe("moss code on the v1 cli path", () => {
  test("a v1 hello with role cli, then agent.start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-code-v1-"));
    const sock = join(dir, "core.sock");
    const seen: { method: string; params: any }[] = [];
    const server = Bun.listen({
      unix: sock,
      socket: {
        data(s, chunk) {
          for (const line of Buffer.from(chunk).toString("utf8").split("\n").filter(Boolean)) {
            const m = JSON.parse(line) as { id: number; method: string; params: any };
            seen.push({ method: m.method, params: m.params });
            s.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: m.method === "agent.start" ? { session: "agent_v1" } : { ok: true } })}\n`);
          }
        },
      },
    });
    try {
      const lines: string[] = [];
      const code = await runCodeCommand(["--backend", "cursor", "-p", "hi"], {
        call: makeV1CliCall("moss-code", { socketPath: () => sock, endpointAnswers: async () => true, token: async () => "dummy-token", mossCall }),
        log: (l) => lines.push(l), error: (l) => lines.push(l), cwd: "/Users/me/p", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" },
      });
      expect(code).toBe(0);
      expect(seen.map((s) => s.method)).toEqual(["protocol.hello", "agent.start"]);
      expect(seen[0]!.params).toEqual({ protocolVersion: 1, role: "cli", token: "dummy-token", clientName: "moss-code" });
      expect(seen[1]!.params).toEqual({ backend: "cursor", computer: "Studio", root: "home/Studio/p", prompt: "hi" });
      expect(lines).toEqual(["Started coding session agent_v1 (cursor) in home/Studio/p."]);
    } finally {
      server.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no engine answering is said plainly", async () => {
    const lines: string[] = [];
    const code = await runCodeCommand(["--backend", "cursor"], {
      call: makeV1CliCall("moss-code", { socketPath: () => "/nowhere", endpointAnswers: async () => false, token: async () => "x", mossCall }),
      log: () => {}, error: (l) => lines.push(l), cwd: "/Users/me", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" },
    });
    expect(code).toBe(1);
    expect(lines).toEqual(["moss code: MOSS isn't running on this environment: start it, then try again"]);
  });

  test("the engine is probed and the token read once, however many requests follow", async () => {
    let probes = 0, tokens = 0;
    const sent: string[] = [];
    const call = makeV1CliCall("moss-task", {
      socketPath: () => "/s", endpointAnswers: async () => (probes++, true), token: async () => (tokens++, "t"),
      mossCall: async (_e, hello, method) => (sent.push(`${hello.role}:${hello.clientName}:${method}`), {}),
    });
    await call("a"); await call("b"); await call("c");
    expect([probes, tokens, sent]).toEqual([1, 1, ["cli:moss-task:a", "cli:moss-task:b", "cli:moss-task:c"]]);
  });
});

test("moss code names the agents there are, when none or an unknown one is given", async () => {
  const err: string[] = [];
  const call = async (method: string) => {
    if (method === "agent.backends") return { backends: [{ id: "moss-code", userStartable: true }, { id: "inner", userStartable: false }] };
    throw new Error("no agent backend named kodex");
  };
  const deps = { call, log() {}, error: (l: string) => { err.push(l); }, cwd: "/Users/me", home: "/Users/me", env: { MOSS_COMPUTER: "Studio" } };
  expect(await runCodeCommand([], deps)).toBe(1);
  expect(await runCodeCommand(["--backend", "kodex"], deps)).toBe(1);
  expect(err[0]).toContain("name the agent with --backend, like moss-code");
  expect(err[0]).not.toContain("moss agents backends");
  expect(err[1]).toBe("moss code: no agent backend named kodex. Choose one of moss-code");
});
