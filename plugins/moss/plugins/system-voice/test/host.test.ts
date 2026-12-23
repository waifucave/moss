// This Mac's voice, over a stand-in for its program: a model that isn't here yet is fetched once, and what macOS can't do is said in a few words.
import { afterEach, describe, expect, test } from "bun:test";
import { listen, ready, setProgram, speak } from "../host/index";

const ctx = { signal: new AbortController().signal };
const audio = new Uint8Array(3200);
/** The program answering each call by its first word, in turn. */
function program(answers: Record<string, (string | object)[]>) {
  const calls: string[][] = [];
  setProgram((args) => {
    calls.push([...args]);
    const next = answers[args[0]!]?.shift() ?? {};
    return { out: new Response(typeof next === "string" ? next : JSON.stringify(next)).body!, exited: Promise.resolve(0) };
  });
  return calls;
}
afterEach(() => setProgram(undefined));

describe("this Mac's voice", () => {
  test("writes down a recording, in the language asked for", async () => {
    const calls = program({ listen: [{ text: "Hallo." }] });
    expect(await listen({ audio, format: "pcm16-16k", language: "de" }, ctx)).toEqual({ text: "Hallo." });
    expect(calls).toEqual([["listen", "--language", "de"]]);
  });
  test("a language's model that isn't here is fetched, once for two phrases, and the words come after it", async () => {
    const calls = program({ listen: [{ error: "model" }, { error: "model" }, { text: "one" }, { text: "two" }], install: [{ ready: true }] });
    const both = await Promise.all([listen({ audio, format: "pcm16-16k" }, ctx), listen({ audio, format: "pcm16-16k" }, ctx)]);
    expect(both.map((x) => x.text).sort()).toEqual(["one", "two"]);
    expect(calls.filter((c) => c[0] === "install")).toHaveLength(1);
  });
  test("a fetch that didn't work is told in words", async () => {
    program({ listen: [{ error: "model" }], install: [{ error: "failed" }] });
    await expect(listen({ audio, format: "pcm16-16k" }, ctx)).rejects.toThrow("is this Mac online?");
  });
  test("is ready with the model here or still to come, and not for a language macOS doesn't know", async () => {
    program({ ready: [{ ready: true }, { ready: false, why: "model" }, { ready: false, why: "language" }] });
    expect(await ready()).toEqual({ ready: true });
    expect(await ready()).toEqual({ ready: true });
    expect(await ready()).toMatchObject({ ready: false, why: expect.stringContaining("choose another") });
  });
  test("a copy of MOSS without the program says so, and never tries", async () => {
    setProgram(undefined);
    expect(await ready()).toEqual({ ready: false, why: "its program isn't in this copy of MOSS" });
  });
  test("speaks the words it is given, as sound", async () => {
    const calls = program({ speak: ["sound"] });
    expect(await new Response(await speak({ text: "Hello.", voice: "default", format: "pcm16-24k" }, ctx)).text()).toBe("sound");
    expect(calls).toEqual([["speak"]]);
  });
});
