// The person's deletions from their terminal (the deletion lane): nothing is sent without a terminal and DELETE typed.
import { describe, expect, test } from "bun:test";
import { runDelete } from "../src/delete-cli";

const BOTS = [{ id: "nova", name: "Nova" }, { id: "luna", name: { en: "Luna" } }, { id: "luna-2", name: "Luna" }];
const ARCHIVED = [{ id: "old-one", name: "Old one", archivedAt: 1 }];

/** `sent`: the changes asked for. What only reads the bots is answered beside it. */
function env(o: { interactive?: boolean; typed?: string | null; answer?: unknown; bots?: unknown[]; reads?: unknown } = {}) {
  const read: string[] = [];
  const sent: { method: string; params: unknown }[] = [];
  const lines: string[] = [];
  return {
    sent, lines, read,
    e: {
      request: async (method: string, params: unknown) => {
        if (method === "bot.records" || method === "bot.archived") { read.push(method); return o.reads ?? { bots: method === "bot.archived" ? ARCHIVED : o.bots ?? BOTS }; }
        sent.push({ method, params });
        return o.answer ?? { applied: true };
      },
      interactive: o.interactive ?? true,
      readLine: async () => (o.typed === undefined ? "DELETE" : o.typed),
      out: (l: string) => lines.push(l),
      err: (l: string) => lines.push(l),
    },
  };
}

describe("moss account|session|bot delete", () => {
  test("typed DELETE: the engine's method with confirm, and what stays is said", async () => {
    const t = env({ answer: { applied: true, pending: ["sign-in"] } });
    expect(await runDelete(["account", "delete"], t.e)).toBe(0);
    expect(t.sent).toEqual([{ method: "account.delete", params: { confirm: true, typed: "DELETE" } }]);
    expect(t.lines.join("\n")).toContain("Stays:");
    expect(t.lines.join("\n")).toContain("sign-in");
    const s = env();
    expect(await runDelete(["session", "delete", "c_abc"], s.e)).toBe(0);
    expect(s.sent).toEqual([{ method: "session.delete", params: { id: "c_abc", confirm: true } }]);
    // An environment that ran one of its agents and is off: it isn't said to be gone from there.
    const off = env({ answer: { applied: true, later: ["Laptop"] } });
    expect(await runDelete(["session", "delete", "c_abc"], off.e)).toBe(0);
    expect(off.lines.join("\n")).toContain("What its agents kept on Laptop is still there: MOSS deletes it once Laptop can be reached.");
    const b = env();
    expect(await runDelete(["bot", "delete", "nova"], b.e)).toBe(0);
    expect(b.sent).toEqual([{ method: "bot.delete", params: { id: "nova", confirm: true } }]);
  });

  test("without a terminal, or with anything but DELETE typed, nothing is sent", async () => {
    for (const o of [{ interactive: false }, { typed: "yes" }, { typed: null }]) {
      const t = env(o);
      expect(await runDelete(["bot", "delete", "nova"], t.e)).toBe(1);
      expect(t.sent).toEqual([]);
      if (o.interactive === false) expect(t.read).toEqual([]);
    }
  });

  test("a bot goes by the name the lists show, in any case, and its name and id are said before the question", async () => {
    for (const [word, id, said] of [["Nova", "nova", "the bot Nova (nova)"], [" old ONE ", "old-one", "the bot Old one (old-one, archived)"], ["luna-2", "luna-2", "the bot Luna (luna-2)"]] as const) {
      const t = env();
      expect(await runDelete(["bot", "delete", word], t.e)).toBe(0);
      expect(t.lines[0]).toBe(`This deletes ${said} for good. It can't be undone.`);
      expect(t.sent).toEqual([{ method: "bot.delete", params: { id, confirm: true } }]);
    }
  });

  test("a name two bots share is refused with their ids; an id is always its own bot, and the other of that name is said", async () => {
    const t = env();
    expect(await runDelete(["bot", "delete", "Luna"], t.e)).toBe(1);
    expect(t.lines).toEqual(["2 bots are named Luna: give the id of the one you mean (luna; luna-2)"]);
    expect(t.sent).toEqual([]);
    const byId = env();
    expect(await runDelete(["bot", "delete", "luna"], byId.e)).toBe(0);
    expect(byId.lines[1]).toBe("Not meant: Luna (luna-2).");
    expect(byId.sent).toEqual([{ method: "bot.delete", params: { id: "luna", confirm: true } }]);
  });

  test("no such bot: the ones there are, with their ids, and no question", async () => {
    const t = env();
    expect(await runDelete(["bot", "delete", "No Such!"], t.e)).toBe(1);
    expect(t.lines).toEqual(["there is no bot No Such! to delete (a bot a plugin brings goes with its plugin). The bots here: Nova (nova), Luna (luna), Luna (luna-2), Old one (old-one, archived)"]);
    expect(t.sent).toEqual([]);
  });

  test("an engine that answers in another shape deletes nothing", async () => {
    const t = env({ reads: { list: [] } });
    expect(await runDelete(["bot", "delete", "nova"], t.e)).toBe(1);
    expect(t.lines[0]).toContain("can't read MOSS's answer");
    expect(t.sent).toEqual([]);
  });

  test("a session's id in a form no session has is said to be none", async () => {
    const t = env();
    const request = async () => { throw new Error("invalid params for session.delete"); };
    expect(await runDelete(["session", "delete", "my talk"], { ...t.e, request })).toBe(1);
    expect(t.lines.at(-1)).toBe("there is no session my talk");
  });

  test("a usage line for anything else", async () => {
    const t = env();
    expect(await runDelete(["session", "delete"], t.e)).toBe(2);
    expect(await runDelete(["bot", "rm", "x"], t.e)).toBe(2);
    expect(t.sent).toEqual([]);
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOTS_METHODS, MOSS_PROTOCOL_VERSION, type SessionView } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../core/src/auth/moss-caller";
import { MossTokens } from "../../core/src/auth/moss-tokens";
import { createMossServer, laneMethodHandlers } from "../../core/src/ipc/moss";
import { accountDeletionMethods } from "../../core/src/deletion/account-rpc";
import { botDeletionMethods } from "../../core/src/deletion/bot-rpc";
import { sessionDeletionMethods } from "../../core/src/deletion/session-rpc";
import type { AccountClient } from "../../core/src/identity/account";
import { makeV1CliCall } from "../src/v1-call";

test("the v1 CLI hello and engine deletion handlers accept all three confirmed requests", async () => {
  const home = mkdtempSync(join(tmpdir(), "moss-delete-cli-"));
  const removed: string[] = [];
  const openCard = () => { throw new Error("unexpected app card"); };
  const account = {
    accountId: async () => "fixture", deletionMark: async () => null,
    deleteAccount: async () => { removed.push("account"); return { pending: [] }; },
    forgetSession: async () => {}, setDeletionMark: async () => {}, clearDeletionMark: async () => {},
  } as unknown as AccountClient;
  const server = createMossServer({
    deviceId: "d".repeat(32), serverVersion: "test", processes: new SessionProcesses(),
    tokens: new MossTokens({ verifyCli: async t => t === "fixture" }),
    probe: () => ({ pid: 4242, ancestors: [1], floor: "outside-floor", probe: {
      sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false,
    } }),
    handlers: laneMethodHandlers({
      ...accountDeletionMethods({ home, openCard, account, clock: { now: Date.now } }),
      [BOTS_METHODS.botRecords.name]: async () => ({ bots: [{ id: "nova", name: "Nova" }] }),
      [BOTS_METHODS.botArchived.name]: async () => ({ bots: [] }),
      ...botDeletionMethods({ home, openCard, bots: {
        nameOf: id => id, sessionRemoved() {}, deleteBot: async id => { removed.push(id); return []; },
      } }),
      ...sessionDeletionMethods({ home, openCard, host: {
        get: id => ({ id, kind: "coding" } as SessionView),
        goesWith: id => [{ id, kind: "coding" }] as never,
        remove: async id => { removed.push(id); return [{ id, kind: "coding" }]; },
      } }),
    }),
  });
  let seq = 0;
  const request = makeV1CliCall("cli-delete", {
    socketPath: () => "fixture", endpointAnswers: async () => true, token: async () => "fixture",
    async mossCall(_, hello, method, params) {
      const socket = {};
      const { conn } = await server.hello(socket, ++seq, { ...hello, protocolVersion: MOSS_PROTOCOL_VERSION }, () => {});
      try { return await server.handle(conn, method, params); }
      finally { server.closed(conn, socket); }
    },
  });
  try {
    for (const args of [["session", "delete", "c_abc"], ["bot", "delete", "nova"], ["account", "delete"]]) {
      const t = env();
      const code = await runDelete(args, { ...t.e, request });
      expect(t.lines.at(-1)).toBe("Deleted.");
      expect(code).toBe(0);
    }
    expect(removed).toEqual(["c_abc", "nova", "account"]);
  } finally {
    server.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});
