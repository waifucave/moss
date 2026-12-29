// A plugin's own page switching on what only the person switches on: main says whether their press was behind it.
import { describe, expect, test } from "bun:test";
import { layerCallParams } from "../src/main/ui/layer-call";

const fields: Record<string, { userOnly?: boolean }> = { shows: { userOnly: true }, quiet: {} };
const rig = (pressed: boolean) => {
  let spent = 0;
  return { send: (params: unknown) => layerCallParams(params, { field: async (k) => fields[k], press: () => { spent++; return pressed; } }), spent: () => spent };
};
const set = (key: string, value: unknown) => ({ call: "settings.set", args: [key, value] });

describe("a part's own settings.set", () => {
  test("right after the person's press it is said to be by their hand; without one it isn't", async () => {
    expect(await rig(true).send(set("shows", true))).toEqual({ ...set("shows", true), byHand: true });
    expect(await rig(false).send(set("shows", true))).toEqual(set("shows", true));
  });
  test("a page's own word for it is taken out of every call", async () => {
    const r = rig(false);
    for (const p of [set("shows", true), set("quiet", true), { call: "host.call", args: ["x"] }]) expect(await r.send({ ...p, byHand: true })).toEqual(p);
  });
  test("another setting, or the switch turned off, goes as it came and spends no press", async () => {
    const r = rig(true);
    for (const p of [set("quiet", true), set("shows", false), set("gone", true), { call: "settings.get", args: ["shows"] }]) expect(await r.send(p)).toEqual(p);
    expect(r.spent()).toBe(0);
  });
});
