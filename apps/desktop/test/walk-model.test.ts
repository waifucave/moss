import { expect, test } from "bun:test";
import { startWalkModel } from "../scripts/walk-model";

test("a summary over a cached prefix does not take the next scripted turn", async () => {
  let calls = 0;
  const phrase = "Count the orchard baskets", summary = "The empty baskets are in the shed.";
  const model = startWalkModel(0, () => [{
    phrase,
    rounds: () => { calls++; return { text: "There are six baskets." }; },
  }], () => {}, summary);
  const ask = async (texts: string[]) => {
    const response = await fetch(model.url + "/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        tools: [{ name: "Read" }],
        messages: [{ role: "user", content: texts.map(text => ({ type: "text", text })) }],
      }),
    });
    expect(response.ok).toBe(true);
    return ((await response.json()) as { content: { text: string }[] }).content[0]!.text;
  };
  try {
    expect(await ask([phrase, "The conversation above is being compacted."])).toBe(summary);
    expect(calls).toBe(0);
    expect(await ask([phrase])).toBe("There are six baskets.");
    expect(calls).toBe(1);
    expect(model.asked().map(m => m.kind)).toEqual(["summary", "turn"]);
  } finally { model.stop(); }
});
