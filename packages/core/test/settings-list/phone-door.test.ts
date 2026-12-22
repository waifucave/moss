// Settings' own pages from a paired phone, through the real MOSS server's door (`createMossServer`, the link door): private files, saved
// secrets and a plugin's notifications run on the environment's own handlers; a plugin's removal always asks on its card, and the web
// companion and another environment have none of these calls.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ERR, MOSS_ERR, MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { SessionProcesses } from "../../src/auth/moss-caller";
import { MossTokens } from "../../src/auth/moss-tokens";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { linkClientServer } from "../../src/ipc/link-clients";
import { createMossServer, laneMethodHandlers, type MossConn } from "../../src/ipc/moss";
import { notifyMuteMethods } from "../../src/notify/service";
import type { PeerFacts } from "../../src/platform/caller-probe";
import { readRuleMethods } from "../../src/settings-list/reads";
import { SecretPrompts } from "../../src/settings-list/secret-prompts";

const PHONE = "p".repeat(32), WEB = "w".repeat(32);
const outside: PeerFacts = { pid: 4242, ancestors: [1], probe: { sandboxedMac: false, inHostNamespacesLinux: true, tokenRestrictedWin: false, appContainerWin: false }, floor: "outside-floor" };
const cleanup: (() => void)[] = [];
afterEach(() => { for (const c of cleanup.splice(0).reverse()) c(); });

function boot() {
  const home = mkdtempSync(join(tmpdir(), "moss-phone-settings-"));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "sdk"));
  mkdirSync(join(home, "Private"));
  const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
  const asked: [string, unknown][] = [];
  const recorded = (method: string, answer: unknown) => ({ [method]: async (_c: unknown, p: unknown) => { asked.push([method, p]); return answer; } });
  const server = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32), appToken: "a".repeat(43), appPeer: "none", probe: () => outside,
    handlers: {
      ...laneMethodHandlers(readRuleMethods({ home, userHome: home, changed: () => {} })),
      ...laneMethodHandlers(notifyMuteMethods({ home })),
      ...laneMethodHandlers(new SecretPrompts(new MemorySecretStore(), () => {}).methods((d) => d === PHONE)),
      ...recorded("plugin.remove", { applied: false, card: "card_1" }),
      ...recorded("plugin.setEnabled", { applied: true }),
      ...recorded("plugin.auth.signIn", { state: "signed-in" }),
    },
  });
  cleanup.push(() => server.dispose());
  const door = linkClientServer(server, { get: (id) => ({ kind: id === PHONE ? "phone" : "browser" }) as never });
  let connId = 100;
  const link = async (role: "remote" | "web", device: string): Promise<MossConn> => {
    const r = await door.hello({ device, link: true }, ++connId, { protocolVersion: MOSS_PROTOCOL_VERSION, role, clientName: `test-${role}`, device, token: tokens.mint({ role, device }) }, () => {});
    return r.conn as MossConn;
  };
  return { server, asked, phone: () => link("remote", PHONE), web: () => link("web", WEB) };
}

test("a paired phone keeps the private files, the saved secrets and a plugin's notifications", async () => {
  const b = boot();
  const phone = await b.phone();
  const call = (m: string, p: unknown = {}) => b.server.handle(phone, m, p);
  expect(await call("reads.list")).toEqual({ rules: [] });
  expect(await call("reads.deny", { rule: "~/Private" })).toEqual({ rules: ["Read(~/Private/**)"] });
  expect(await call("reads.remove", { rule: "Read(~/Private/**)" })).toEqual({ rules: [] });
  const value = crypto.randomUUID();
  const saved = await call("secret.save", { name: "calendar", purpose: "Read the calendar", value });
  expect(saved).toEqual({ secrets: [{ name: "calendar", purpose: "Read the calendar", lastUsedHere: null }] });
  expect(JSON.stringify([saved, await call("secret.saved")]).includes(value)).toBe(false);
  expect(await call("secret.remove", { name: "calendar" })).toEqual({ secrets: [] });
  expect(await call("notify.setMuted", { pluginId: "tarot", muted: true })).toEqual({ ok: true });
  expect(await call("notify.mutes")).toEqual({ muted: ["tarot"] });
});

test("a phone's removal of a plugin always asks on the card, and its provider sign-in always carries a key", async () => {
  const b = boot();
  const phone = await b.phone();
  await expect(b.server.handle(phone, "plugin.remove", { id: "tarot" })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
  await expect(b.server.handle(phone, "plugin.auth.signIn", { id: "moss/model-anthropic", index: 0 })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
  expect(await b.server.handle(phone, "plugin.remove", { id: "tarot", card: true })).toEqual({ applied: false, card: "card_1" });
  expect(await b.server.handle(phone, "plugin.setEnabled", { id: "tarot", enabled: false })).toEqual({ applied: true });
  expect(await b.server.handle(phone, "plugin.auth.signIn", { id: "moss/model-anthropic", index: 0, key: "k" })).toEqual({ state: "signed-in" });
  expect(b.asked.map(([m]) => m)).toEqual(["plugin.remove", "plugin.setEnabled", "plugin.auth.signIn"]);
});

test("the web companion and another environment have none of these calls", async () => {
  const b = boot();
  const web = await b.web();
  for (const m of ["reads.list", "secret.saved", "notify.mutes", "plugin.remove", "plugin.setEnabled", "plugin.auth.signIn"]) {
    await expect(b.server.handle(web, m, {})).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
    await expect(b.server.dispatch(m, {}, { caller: { kind: "peer", device: "e".repeat(32) }, role: "peer" })).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
  }
});
