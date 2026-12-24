// Which of the person's environments keeps a session, and what they do with it there (`KeptThere`): every door of theirs asks this one part.
import { expect, test } from "bun:test";
import { ContractError } from "../../contracts/common";
import { KeptThere, type KeptThereOptions } from "../kept-there";

const SESSIONS: Record<string, { kind: string; computer: string }> = {
  c_here: { kind: "coding", computer: "Studio" }, c_there: { kind: "coding", computer: "Laptop" }, a_there: { kind: "agent", computer: "Laptop" },
};
const host = { get: (id: string) => SESSIONS[id], runsElsewhere: (id: string) => SESSIONS[id]?.computer === "Laptop" } as unknown as KeptThereOptions["host"];
const sent: unknown[] = [];
const part = (ask?: KeptThereOptions["ask"]) => new KeptThere({ host, send: async (...m) => { sent.push(m); return { seq: 3 }; }, ...(ask === undefined ? {} : { ask }) });
const why = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

test("a session kept here is nobody else's; one kept there is that environment's, and only a coding session's acts are done there", () => {
  const p = part(async () => ({}));
  expect(["c_here", "c_there", "a_there", "c_none"].map((id) => [p.keeper(id), p.acts(id)])).toEqual([[undefined, undefined], ["Laptop", "Laptop"], ["Laptop", undefined], [undefined, undefined]]);
});

test("where no environment can be asked only a message goes there", async () => {
  const p = part();
  expect([p.asks, p.keeper("c_there"), p.acts("c_there")]).toEqual([false, "Laptop", undefined]);
  expect(await p.send("Laptop", "c_there", { text: "Hello" } as never, { text: "Hello" } as never)).toEqual({ seq: 3 });
  expect(sent.at(-1)).toEqual(["Laptop", "c_there", { text: "Hello" }, { text: "Hello" }]);
  expect(await why(p.act("Laptop", { method: "session.setModel", params: { id: "c_there" } }))).toBe("This environment has no way to ask Laptop.");
});

test("each thing goes by its own call; an environment that is away is said in a sentence, and its own refusal stays as it says it", async () => {
  const asked: unknown[] = [];
  const p = part(async (computer, call, params) => { asked.push([computer, call, params]); return { path: "/laptop/one.png" }; });
  await p.act("Laptop", { method: "session.setModel", params: { id: "c_there" }, phone: true });
  expect(await p.picture("Laptop", { id: "c_there", mediaType: "image/png", dataBase64: "AA==" })).toBe("/laptop/one.png");
  await p.askFile("Laptop", { id: "c_there", name: "notes.md" } as never);
  expect(asked).toEqual([
    ["Laptop", "session.act", { method: "session.setModel", params: { id: "c_there" }, phone: true }],
    ["Laptop", "picture.put", { id: "c_there", mediaType: "image/png", dataBase64: "AA==" }],
    ["Laptop", "session.file", { id: "c_there", name: "notes.md" }],
  ]);
  const act = { method: "session.setModel", params: { id: "c_there" } };
  expect(await why(part(async () => { throw new ContractError("computer_offline", "Laptop can't be reached now."); }).act("Laptop", act))).toBe("Laptop can't be reached now, and this session is there. Try again when it is back.");
  expect(await why(part(async () => { throw new ContractError("refused", "The model isn't there."); }).act("Laptop", act))).toBe("The model isn't there.");
});
