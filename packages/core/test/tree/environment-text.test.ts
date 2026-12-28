// No engine, provider or installed home. Use the same prompt and tool definitions the two sessions receive.
import { expect, test } from "bun:test";
import { attachedInstruction, withInstructionInDescriptions } from "../../src/agents/bridge/attached";
import { GROUP_DESCRIPTIONS } from "../../src/agents/bridge/group";
import { agentRouting } from "../../src/agents/moss-code/routing";
import { botPaths } from "../../src/bots/paths";
import { memoryBlock } from "../../src/bots/prompt";
import { devicesBlock, harnessPrompt } from "../../src/runtime-sdk/turn-loop/prompt";
import { coreToolsServer } from "../../src/runtime-sdk/turn-loop/servers";

function example(count: number, at = "Laptop") {
  const names = ["Laptop", "Studio", "Desk"].slice(0, count);
  const computers = names.map((name, i) => ({
    name, id: String(i + 1).repeat(8), online: i !== 2, os: "macos" as const, main: i === 0,
  }));
  const tree = {
    names: () => names,
    directory: {
      self: () => "Laptop",
      get: (name: string) => {
        const c = computers.find((x) => x.name === name);
        return c && { ...c, device: c.id.repeat(4), aliases: [], level: "automatic" as const };
      },
    },
    nameOfDevice: (device: string) => computers.find((c) => c.id.repeat(4) === device)?.name,
    resolve: () => { throw new Error("no file accesses"); },
  };
  const routing = agentRouting({ tree, home: "/example", os: "macos" })({
    sessionId: "s_one", computer: "Laptop", kind: "coding", shellMode: "attached",
    attachedComputer: tree.directory.get(at)?.device, gate: { mayAct: () => true }, hold: async () => true,
  })!;
  const memory = memoryBlock({ paths: botPaths("/example", "luna"), computer: "Laptop", shell: "attached" });
  const input = { bot: { id: "luna", name: "Luna", instructions: "" }, kind: "bot" as const, computer: "Laptop", memory, computers, attached: true, attachedTo: at };
  const bot = harnessPrompt(input);
  const coding = routing.instructions;
  const list = async () => JSON.stringify(await (coreToolsServer(() => routing.tools).instance as { listTools(): unknown }).listTools());
  return { input, bot, coding, routing, list, computers };
}

test("environment instructions and schemas fit in one short block per session", async () => {
  for (const count of [1, 3]) {
    const { bot, coding, list } = example(count);
    const tools = await list();
    const block = bot.slice(bot.indexOf("<memory>"), bot.indexOf("</devices>") + "</devices>".length);
    // Characters on 02dc49bb38, with the same empty index, registry and serialized listTools output.
    // The rest of the prompt is unchanged. Estimate tokens at four characters each.
    const before = count === 1 ? { bot: 7087, coding: 5590 } : { bot: 7178, coding: 5590 };
    const saved = { bot: before.bot - block.length - tools.length, coding: before.coding - coding.length - tools.length };
    console.log(count, "environments, characters saved per turn", saved);
    expect(saved.bot).toBeGreaterThan(3600);
    expect(saved.coding).toBeGreaterThan(3000);
    expect(tools).toContain("attach_environment");
  }
});

test("the devices block gives the opening facts once, with the session host and attachment distinct", async () => {
  const { bot, coding, input, routing, list } = example(3, "Studio");
  const rule = "only on the attached environment";
  expect(input.memory).not.toMatch(/attach_environment|transfer_files|list_environments|live folder|leading `cd`|Laptop/);
  expect(input.memory).toContain("home/memory/");
  expect(bot.indexOf("<devices>")).toBeGreaterThan(bot.indexOf("</memory>"));
  for (const text of [bot, coding]) {
    expect(text.split(rule)).toHaveLength(2);
    expect(text).toContain("the user's paired devices");
    expect(text).toContain("Tool search covers all environments");
    expect(text).toContain("Paths MOSS gives you stay available");
    expect(text).toContain("session host, online)");
    expect(text).toContain("Studio (22222222, macos, online, attached)");
    expect(text).toContain("Desk (33333333, macos, offline)");
    expect(text).not.toMatch(/attach_environment|list_environments|transfer_files|list_index/);
  }
  const descriptions = Object.fromEntries(routing.tools.map(t => [t.name, t.description]));
  expect(descriptions.list_environments).toContain("live availability");
  expect(descriptions.attach_environment).toContain("by name, ID or list index");
  expect(descriptions.attach_environment).toContain("across turns");
  expect(descriptions.transfer_files).toContain("without overwriting");
  for (const name of ["list_environments", "attach_environment", "transfer_files"] as const) {
    expect(descriptions[name]).toBe(GROUP_DESCRIPTIONS[name]);
    expect(descriptions[name]).not.toMatch(/plugin tools|browser tabs|Changing folders/);
  }
  const before = await list();
  routing.attach("Laptop");
  expect(routing.instructions).toBe(coding);
  expect(await list()).toBe(before);
  const live = await routing.tools.find(t => t.name === "list_environments")!.run({});
  expect(live.text).toMatch(/Laptop.*selected_for_turn: true/);
  expect(live.text).not.toMatch(/Studio.*selected_for_turn: true/);
});

test("changes to online status and attachment stay behind the same prompt prefix", async () => {
  const { input, bot, list } = example(3);
  const changed = harnessPrompt({ ...input, attachedTo: "Desk", computers: input.computers.map(c => ({ ...c, online: c.name !== "Studio" })) });
  const firstRow = (text: string) => text.slice(0, text.indexOf("- Laptop ("));
  expect(firstRow(changed)).toBe(firstRow(bot));
  expect(changed).toContain("Desk (33333333, macos, online, attached)");
  expect(await list()).toEqual(await example(1).list());
  const many = Array.from({ length: 70 }, (_, n) => ({ name: "Env" + n, online: true }));
  const capped = devicesBlock("Env68", many, false, true, undefined, "Env69");
  expect(capped.match(/^- Env/gm)).toHaveLength(64);
  expect(capped).toContain("Env68 (session host, online)");
  expect(capped).toContain("Env69 (online, attached)");
  const phone = devicesBlock("Laptop", [{ name: "Phone", phone: true, online: true }], false, true, undefined, "Phone");
  expect(phone).toContain("Phone (phone, online, attached)");
  expect(phone).toContain("MOSS folder and no shell");
  expect(bot).not.toContain("A phone has");
});

test("the harness gets the same facts once and keeps its built-ins on the host", () => {
  const { coding } = example(3, "Studio");
  const group = Object.entries(GROUP_DESCRIPTIONS).map(([name, description]) => ({ name, description }));
  const instruction = attachedInstruction({ server: "moss", tools: group.map(t => t.name), opening: coding })!;
  expect(instruction).toContain("exec_command, apply_patch, view_image");
  expect(instruction).toContain("built-in tools only while attached to the session host");
  expect(instruction).toEndWith(coding);
  const text = withInstructionInDescriptions(group, instruction).map(t => t.description).join("\n");
  expect(text.split("<devices>")).toHaveLength(2);
  expect(text.split("by name, ID or list index")).toHaveLength(2);
});
