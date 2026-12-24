// The one door between the person's environments (links/one-door.ts): where a call runs.
import { describe, expect, test } from "bun:test";
import { carried, LIVES, MOSS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { MethodError } from "../../rpc/handler";
import { OneDoor } from "../one-door";

const APP: Caller = { kind: "user", client: "app" };
const PHONE = { kind: "user", client: "remote", device: "phone" } as Caller;
const FAR = "agent_far";

/** An environment that keeps every session but `agent_far`, which is Laptop's. */
function setup(answer: (method: string) => unknown = () => ({ ok: true }), mayStart = true) {
  const went: unknown[] = [], settled: string[] = [];
  const door = new OneDoor({
    there: () => ({ acts: (id: string) => (id === FAR ? "Laptop" : undefined), settled: async (id: string) => { settled.push(id); }, act: async (keeper: string, call: { method: string }) => { went.push([keeper, call]); return answer(call.method); } }) as never,
    phoneMay: () => mayStart,
  });
  const press = (method: string, params: unknown, caller = APP) => door.through(method, params, caller, () => "here");
  return { press, went, settled };
}

describe("the one door", () => {
  const all = [...LIVES.keys()].flatMap((m) => { const l = carried(m); return l === undefined ? [] : [[m, l.key] as const]; });

  test("every call it carries runs where the session is kept, as it was made; the same call for one kept here runs here", async () => {
    const { press, went } = setup(() => { throw new ContractError("refused", "said there"); });
    for (const [method, key] of all) {
      const there = press(method, { [key]: FAR, more: 1 });
      // A read has what is known here to fall back on; a press says what that environment said.
      if (carried(method)!.elseHere === true) expect(await there).toBe("here"); else await expect(there).rejects.toThrow("said there");
      expect(went.pop()).toEqual(["Laptop", { method, params: { [key]: FAR, more: 1 } }]);
      expect(await press(method, { [key]: "agent_here" })).toBe("here");
    }
    expect(went).toEqual([]);
  });

  test("a call with a way of its own, one about this device and one that names nothing run here", async () => {
    const { press, went } = setup();
    for (const [method, lives] of LIVES) if (carried(method) === undefined) expect(await press(method, { [lives.key ?? "id"]: FAR })).toBe("here");
    expect(await press("models.list", {})).toBe("here");
    expect(went).toEqual([]);
  });

  test("only the person's own call is carried", async () => {
    const { press, went } = setup();
    for (const caller of [{ kind: "plugin", pluginId: "weather" }, { kind: "session", sessionId: "s_1" }, { kind: "peer", device: "laptop" }] as unknown as Caller[]) expect(await press("session.setModel", { id: FAR }, caller)).toBe("here");
    expect(went).toEqual([]);
  });

  test("a phone's call says it is a phone's; one that may not change a session here doesn't there", async () => {
    const may = setup();
    await may.press("session.setModel", { id: FAR }, PHONE);
    expect(may.went).toEqual([["Laptop", { method: "session.setModel", params: { id: FAR }, phone: true }]]);
    const not = setup(undefined, false);
    await expect(not.press("session.setConfig", { id: FAR }, PHONE)).rejects.toBeInstanceOf(MethodError);
    expect(not.went).toEqual([]);
  });

  test("a session being handed over is asked for once it has settled", async () => {
    const { press, settled } = setup();
    await press("session.interrupt", { id: FAR });
    expect(settled).toEqual([FAR]);
  });

  test("connectors there: one that waits for a sign-in says so with no button here, as its browser is there", async () => {
    const { press } = setup(() => ({ total: 2, needSignIn: 1, items: [{ plugin: "acme/issues", name: "Issues", needSignIn: true, canSignIn: true }, { plugin: "acme/files", name: "Files", needSignIn: false, off: true }] }));
    expect(await press("session.connectors", { id: FAR })).toEqual({ total: 2, needSignIn: 1, items: [{ plugin: "acme/issues", name: "Issues", needSignIn: true }, { plugin: "acme/files", name: "Files", needSignIn: false, off: true }] });
  });

  test("the calls it carries are the person's", () => {
    for (const [method] of all) expect(MOSS_METHODS.get(method)!.roles.some((r) => r === "app" || r === "cli" || r === "remote")).toBe(true);
  });
});
