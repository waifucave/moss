import { acceptChannels, type Channel, type ChannelAcceptHandle, type HostPluginApi, type McpServerTransport } from "@waifucave/moss-plugin-sdk";
import { fileNow, KeptCopies } from "../../office/host/kept-store";
import { isKeptMessage } from "../../office/shared/kept-wire";
import { serveMcp } from "../../creative/host/mcp";
import { board } from "../shared/board";
import { bytesOf, CHANNEL, decode } from "../shared/files";
import { readSource } from "./source";
import { render, runTool, TOOLS } from "./tools";

let accepting: ChannelAcceptHandle | undefined;
const front = new Set<Channel>();
const pending = new Map<string, string>();

let copies: KeptCopies | undefined;
export function start(api: HostPluginApi) {
  const kept = copies = new KeptCopies(api.storage?.dataFolder), now = fileNow(() => api.files!);
  kept.tend();
  accepting = acceptChannels(api, CHANNEL, (channel, meta) => {
    channel.onClose(() => front.delete(channel));
    channel.on(async (message, bytes, reply) => {
      if (isKeptMessage(message)) return void (reply && await kept.serve(channel, message, bytes, reply, now));
      const m = message as { op: string; front?: boolean; name: string; table?: string };
      if (m.op === "front") {
        if (m.front) front.add(channel);
        else front.delete(channel);
      } else if (m.op === "png" && bytes && reply) await reply({}, await render(board(decode(bytes)), "png"));
      else if (m.op === "table" && bytes && reply) await reply({}, bytesOf(readSource({ name: m.name, table: m.table }, bytes)));
    });
    const id = meta.documentId;
    if (typeof id === "string" && pending.has(id)) {
      void channel.send({ op: "open", path: pending.get(id) }).catch(() => undefined);
      pending.delete(id);
    }
  });
  accepting.opened.catch(() => undefined);
}
export function stop() {
  copies?.end(); copies = undefined;
  accepting?.(); accepting = undefined;
  front.clear(); pending.clear();
}

export const ui = {
  async hello() { await accepting?.opened; return { ok: true }; },
  async open(args: unknown) {
    const { documentId, path } = args as { documentId: string; path: string };
    const channel = accepting?.channels().find(c => c.meta.documentId === documentId);
    if (channel) await channel.send({ op: "open", path });
    else {
      pending.set(documentId, path);
      if (pending.size > 64) pending.delete(pending.keys().next().value!);
    }
    return { ok: true };
  },
};

export const mcp = {
  whiteboard: (transport: McpServerTransport, api: HostPluginApi) => serveMcp(transport, {
    name: "whiteboard", version: "1.0.0", tools: TOOLS,
    async call(name, args) {
      if (!api.files) throw new Error("Files are unavailable.");
      return runTool({ files: api.files, current: async kind => {
        const session = (await api.tools?.currentCaller())?.sessionId;
        const matching = accepting?.channels().filter(c => session && c.meta.session === session && c.meta.kind === kind) ?? [];
        const active = matching.filter(c => front.has(c));
        const picked = active.length ? active : matching;
        if (picked.length !== 1) throw new Error("Open one " + kind + " panel in this session or specify a file path.");
        return picked[0]!;
      } }, name, args);
    },
  }),
};
