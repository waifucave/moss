// What a tool is given, against what it takes: every wrong value is said before anything is done, and none is dropped.
import { describe, expect, test } from "bun:test";
import { serveMcp } from "../host/mcp";
import { TOOLS } from "../host/tools";
import { given } from "../shared/args";

const schemaOf = (name: string) => TOOLS.find((t) => t.name === name)!.inputSchema;
const wrong = (name: string, args: unknown): string => {
  const r = given(name, schemaOf(name), args);
  return "wrong" in r ? r.wrong : `taken: ${JSON.stringify(r.args)}`;
};

describe("a tool's arguments", () => {
  test("a missing, extra or wrongly typed value is named, with what the tool takes", () => {
    expect(wrong("OfficeOpen", {})).toBe("Nothing was done. OfficeOpen: it needs `path`.");
    expect(wrong("OfficeOpen", { path: 7 })).toBe("Nothing was done. OfficeOpen: `path` must be text, not 7.");
    expect(wrong("OfficeOpen", { path: "home/a.docx", discard: "yes" })).toBe("Nothing was done. OfficeOpen: `discard` must be true or false, not \"yes\".");
    expect(wrong("OfficeScreenshot", { app: "sheets", path: "home/a.xlsx" })).toBe("Nothing was done. OfficeScreenshot: there is no `path` (it takes app).");
    expect(wrong("OfficeInspect", { app: "sheets", what: "cell" })).toBe("Nothing was done. OfficeInspect: `what` must be one of document, cells, ui, not \"cell\".");
    expect(wrong("OfficeExecute", { app: "sheets", command: "cell.set", params: "A1=5" })).toBe("Nothing was done. OfficeExecute: `params` must be an object, not \"A1=5\".");
    expect(wrong("OfficeStatus", [1])).toBe("Nothing was done. OfficeStatus: its arguments are an object.");
  });

  test("an object written as JSON text, and a null for what is left out, are what was meant", () => {
    expect(given("OfficeExecute", schemaOf("OfficeExecute"), { app: "sheets", command: "cell.set", params: '{"cell":"A1","input":"日本語 🎌"}', path: null })).toEqual({ args: { app: "sheets", command: "cell.set", params: { cell: "A1", input: "日本語 🎌" } } });
    expect(given("OfficeStatus", schemaOf("OfficeStatus"), undefined)).toEqual({ args: {} });
    // An empty choice is one left out; one that a call needs is not.
    expect(given("OfficeInspect", schemaOf("OfficeInspect"), { app: "sheets", what: "" })).toEqual({ args: { app: "sheets" } });
    expect(given("T", { type: "object", properties: { side: { type: "string", enum: ["left", "right"] } }, required: ["side"] }, { side: "" })).toEqual({ wrong: "Nothing was done. T: `side` must be one of left, right, not \"\"." });
  });

  test("lists, ranges, choices of kinds and a null with a meaning of its own", () => {
    const schema = { type: "object", additionalProperties: false, properties: {
      values: { type: "array", items: { type: "number" }, minItems: 1, maxItems: 2 }, side: { type: "integer", minimum: 64, maximum: 1024 },
      layer: { anyOf: [{ type: "integer" }, { type: "string" }] }, sort: { anyOf: [{ type: "object", additionalProperties: false, properties: { column: { type: "string" } }, required: ["column"] }, { type: "null" }] }, measure: { type: ["string", "null"] }, pose: { type: "object", additionalProperties: { type: "number" } },
    } };
    const of = (a: unknown) => { const r = given("T", schema, a); return "wrong" in r ? r.wrong : r.args; };
    expect(of({ values: [1, 2], side: 64, layer: "Sky", sort: null, measure: null })).toEqual({ values: [1, 2], side: 64, layer: "Sky", sort: null, measure: null });
    expect(of({ values: [1, "two"] })).toBe("Nothing was done. T: `values[1]` must be a number, not \"two\".");
    expect(of({ values: [] })).toBe("Nothing was done. T: `values` has 0 items; it takes 1 to 2.");
    expect(of({ side: 20 })).toBe("Nothing was done. T: `side` must be 64 or more, not 20.");
    expect(of({ pose: { ParamAngleX: 10 } })).toEqual({ pose: { ParamAngleX: 10 } });
    expect(of({ pose: { ParamAngleX: "left" } })).toBe("Nothing was done. T: `pose.ParamAngleX` must be a number, not \"left\".");
    // A number written as text is that number; where a text is taken too, it stays the text.
    expect(of({ values: ["-2.5"], side: "128", layer: "3", pose: { ParamAngleX: "10" } })).toEqual({ values: [-2.5], side: 128, layer: "3", pose: { ParamAngleX: 10 } });
    expect(of({ side: 64.5 })).toBe("Nothing was done. T: `side` must be a whole number, not 64.5.");
    expect(of({ layer: true })).toBe("Nothing was done. T: `layer` must be a whole number or text, not true.");
    expect(of({ sort: { by: "Name" } })).toBe("Nothing was done. T: there is no `sort.by` (it takes column).");
  });

  test("a call with a wrong value never reaches the tool; a right one does, as it was meant", async () => {
    const called: unknown[] = [], said: Record<string, any>[] = [];
    const transport = { start: async () => {}, close: async () => {}, send: async (m: Record<string, unknown>) => void said.push(m) } as Parameters<typeof serveMcp>[0];
    await serveMcp(transport, { name: "office", version: "1", tools: TOOLS, call: async (name, args) => { called.push([name, args]); return { content: [{ type: "text", text: "done" }] }; } });
    transport.onmessage!({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "OfficeSave", arguments: { app: "sheets", replace: "true" } } });
    transport.onmessage!({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "OfficeSave", arguments: { app: "sheets", path: null } } });
    await Promise.resolve();
    expect(said[0]!.result).toEqual({ content: [{ type: "text", text: "Nothing was done. OfficeSave: `replace` must be true or false, not \"true\"." }], isError: true });
    expect(called).toEqual([["OfficeSave", { app: "sheets" }]]);
  });
});
