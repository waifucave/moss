// The app changes the level through a bound card. A terminal can change its own environment directly.
import { describe, expect, test } from "bun:test";
import { MOSS_ERR, ERR, type Caller } from "@waifucave/moss-protocol";
import { MossApprovalBroker } from "../../src/approvals/broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { computerMethods } from "../../src/computers/rpc";
import { CoreComputerRegistry } from "../../src/computers/registry";

const clock = { now: () => 1 };
const app: Caller = { kind: "user", client: "app" };
const cli: Caller = { kind: "user", client: "cli" };
const bot: Caller = { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "alpha" };

function make() {
  const registry = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" } });
  const m = computerMethods({ registry });
  const call = (method: string, params: unknown, caller: Caller = app) => m[method]!(params, { caller });
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e as { code?: number }).code);
  return { registry, call, code };
}

describe("computer.* for the app", () => {
  test("a lone Mac lists itself, and gets itself by name or old name; an unknown name is not found", async () => {
    const { registry, call, code } = make();
    const list = (await call("computer.list", {})) as { computers: { name: string; isMain: boolean }[] };
    expect(list.computers.map((c) => c.name)).toEqual(["Studio"]);
    expect(((await call("computer.get", { name: "Studio" })) as { computer: unknown }).computer).toEqual(registry.self());
    expect(await code(call("computer.get", { name: "Nowhere" }))).toBe(ERR.NOT_FOUND);
  });

  test("a lowering applies at once; a raise from the app is refused and changes nothing; from the terminal it applies", async () => {
    const { registry, call, code } = make();
    const start = registry.self().level;
    expect(await call("computer.setLevel", { name: "Studio", level: "read-only" })).toEqual({ applied: true });
    expect(registry.self().level).toBe("read-only");
    expect(await code(call("computer.setLevel", { name: "Studio", level: "automatic" }))).toBe(ERR.INVALID_REQUEST);
    expect(registry.self().level).toBe("read-only");
    expect(await call("computer.setLevel", { name: "Studio", level: start }, cli)).toEqual({ applied: true });
    expect(registry.self().level).toBe(start);
    // A peer's own variant (no name) isn't this door's.
    expect(await code(call("computer.setLevel", { level: "read-only" }))).toBe(ERR.INVALID_PARAMS);
  });

  test("the app raises the level only after the person answers the matching card", async () => {
    const clock = new FakeClock();
    const approvals = new MossApprovalBroker({ clock, localComputer: "Studio" });
    const registry = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" }, cardRecord: (id) => approvals.get(id) });
    const change = computerMethods({ registry, approvals })["computer.setLevel"]!;
    for (const optionId of ["deny", "approve"]) {
      const pending = await change({ name: "Studio", level: "automatic" }, { caller: app });
      const card = approvals.cards().at(-1)!;
      expect(pending).toEqual({ applied: false, card: card.id });
      expect(registry.self().level).toBe("ask-risky");
      expect(await approvals.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame: approvals.frameChannel(card.id)!, input: "click", at: clock.now() } }, { role: "app" })).toBe("accepted");
      await Bun.sleep(0);
      expect(registry.self().level).toBe(optionId === "approve" ? "automatic" : "ask-risky");
    }
  });

  test("a rename keeps the old name as an alias; a taken or bad name is refused", async () => {
    const { registry, call, code } = make();
    expect(await call("computer.rename", { name: "Studio", to: "Desk" })).toEqual({ applied: true });
    expect(registry.self()).toMatchObject({ name: "Desk", aliases: ["Studio"] });
    expect(((await call("computer.get", { name: "Studio" })) as { computer: { name: string } }).computer.name).toBe("Desk");
    expect(await code(call("computer.rename", { name: "Desk", to: "con" }))).not.toBe("ok");
  });

  test("hold.list gives the environment's holds and its user-working mark", async () => {
    const { registry, call } = make();
    expect(await call("hold.list", { computer: "Studio" })).toEqual({ holds: [], userWorking: false });
    const hold = registry.takeHold({ computer: "Studio", target: { kind: "app", app: "Safari" }, session: "s1", pluginId: "moss/cu" });
    registry.markUserWorking("Studio", "Notes");
    expect(await call("hold.list", { computer: "Studio" })).toEqual({ holds: [hold], userWorking: true });
  });

  test("only the user changes an environment", async () => {
    const { call, code } = make();
    expect(await code(call("computer.setLevel", { name: "Studio", level: "read-only" }, bot))).toBe(MOSS_ERR.NOT_THE_USER);
    expect(await code(call("computer.rename", { name: "Studio", to: "Desk" }, bot))).toBe(MOSS_ERR.NOT_THE_USER);
  });
});

describe("computer.peerFolders (lane PW): a Windows holder's unchecked folders, the person's own terminal only", () => {
  test("listed and cleared from the terminal; refused to the app and to a bot; none on an environment with no list", async () => {
    const registry = new CoreComputerRegistry({ clock, self: { name: "Studio", device: "studio00000000000000" } });
    const list = [{ path: "C:\\Users\\me\\proj", why: "x couldn't be moved aside", at: 5 }];
    const m = computerMethods({ registry, peerFolders: { unchecked: () => list, clearUnchecked: (p) => { const had = list.some((u) => u.path === p); list.splice(0); return had; } } });
    const call = (method: string, params: unknown, caller: Caller) => m[method]!(params, { caller });
    const code = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e as { code?: number }).code);
    expect(await call("computer.peerFolders", {}, cli)).toEqual({ unchecked: [{ path: "C:\\Users\\me\\proj", why: "x couldn't be moved aside", at: 5 }], readable: true });
    for (const who of [app, bot]) {
      expect(await code(call("computer.peerFolders", {}, who))).toBe(ERR.UNAUTHORIZED);
      expect(await code(call("computer.peerFolders.clear", { path: "C:\\Users\\me\\proj" }, who))).toBe(ERR.UNAUTHORIZED);
    }
    expect(await call("computer.peerFolders.clear", { path: "C:\\Users\\me\\proj" }, cli)).toEqual({ cleared: true });
    expect(await call("computer.peerFolders", {}, cli)).toEqual({ unchecked: [], readable: true });
    const none = computerMethods({ registry });
    expect(await none["computer.peerFolders"]!({}, { caller: cli })).toEqual({ unchecked: [], readable: true });
    // An unreadable record says so (no folder is given then).
    const unread = computerMethods({ registry, peerFolders: { unchecked: () => null, clearUnchecked: () => false } });
    expect(await unread["computer.peerFolders"]!({}, { caller: cli })).toEqual({ unchecked: [], readable: false });
  });
});
