// A made-up MCP server of the current protocol (2026-07-28) on this computer, with the tasks extension: each request is checked as the
// protocol asks a server to (its version, its headers against its body), so a client that leaves something out is refused here as it
// would be anywhere. `older`: a server from before it, which knows only `initialize`. `both`: one that speaks either. Dummy values only.
export interface CurrentServer {
  url: string;
  /** Each request's method, and what its headers said, in order. */
  readonly seen: { method: string; headers: Record<string, string>; params: Record<string, any> }[];
  /** The tasks it holds, by id: the test moves them on. */
  readonly tasks: Map<string, Record<string, any>>;
  /** What `slow` answers with (a task unless set), and what `ask` needs first. */
  pollIntervalMs: number;
  updates: Record<string, any>[];
  cancelled: string[];
  refused: string[];
  close(): void;
}

const V = "2026-07-28", META = "io.modelcontextprotocol/";
export function startCurrentServer(o: { speaks?: "current" | "older" | "both"; port?: number; tasks?: Map<string, Record<string, any>> } = {}): CurrentServer {
  const speaks = o.speaks ?? "current";
  const me: Omit<CurrentServer, "url" | "close"> = { seen: [], tasks: o.tasks ?? new Map(), pollIntervalMs: 20, updates: [], cancelled: [], refused: [] };
  const TOOLS = [
    { name: "quick", description: "Answers at once.", inputSchema: { type: "object", properties: { where: { type: "string", "x-mcp-header": "Where" } } } },
    { name: "slow", description: "Takes long.", inputSchema: { type: "object", properties: {} } },
    { name: "ask", description: "Asks first.", inputSchema: { type: "object", properties: {} } },
    ...(speaks === "current" ? [{ name: "wrong", inputSchema: { type: "object", properties: { n: { type: "number", "x-mcp-header": "N" } } } }] : []),
  ];
  const server = Bun.serve({
    hostname: "127.0.0.1", port: o.port ?? 0,
    async fetch(req) {
      if (req.method !== "POST") return new Response(null, { status: 405 });
      const m = (await req.json()) as { id?: number; method: string; params?: Record<string, any> };
      const params = m.params ?? {};
      const headers = Object.fromEntries([...req.headers].filter(([k]) => k.startsWith("mcp-")));
      me.seen.push({ method: m.method, headers, params });
      const say = (result: unknown) => Response.json({ jsonrpc: "2.0", id: m.id, result });
      const no = (status: number, code: number, message: string, data?: unknown) => { me.refused.push(`${m.method}: ${message}`); return Response.json({ jsonrpc: "2.0", id: m.id, error: { code, message, ...(data === undefined ? {} : { data }) } }, { status }); };
      const version = params._meta?.[`${META}protocolVersion`];
      if (version === undefined || speaks === "older") {
        if (speaks === "current") return no(400, -32602, `speaks ${V} only`);
        if (m.method === "initialize") return say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "older", version: "1", icons: [{ src: "https://older.example/icon.png" }] } });
        if (m.id === undefined) return new Response(null, { status: 202 });
        if (m.method === "tools/list") return say({ tools: TOOLS });
        if (m.method === "tools/call") return say({ content: [{ type: "text", text: "the older way" }] });
        return new Response("Bad Request", { status: 400 });
      }
      if (version !== V) return no(400, -32022, "Unsupported protocol version", { supported: [V], requested: version });
      const decoded = (v: string | undefined) => (v?.startsWith("=?base64?") ? Buffer.from(v.slice(9, -2), "base64").toString("utf8") : v);
      const name = m.method.startsWith("tasks/") ? params.taskId : params.name;
      if (headers["mcp-protocol-version"] !== V || headers["mcp-method"] !== m.method || decoded(headers["mcp-name"]) !== name) return no(400, -32020, "Header mismatch");
      const can = params._meta[`${META}clientCapabilities`] as { extensions?: Record<string, unknown>; elicitation?: unknown } | undefined;
      if (can === undefined) return no(400, -32602, "no capabilities");
      const tasks = can.extensions?.[`${META}tasks`] !== undefined;
      const task = (id: string) => ({ taskId: id, createdAt: new Date(0).toISOString(), lastUpdatedAt: new Date(0).toISOString(), ttlMs: null, pollIntervalMs: me.pollIntervalMs, ...me.tasks.get(id) });
      switch (m.method) {
        case "server/discover": return say({ resultType: "complete", supportedVersions: speaks === "both" ? [V, "2025-06-18"] : [V], capabilities: { tools: {}, extensions: { [`${META}tasks`]: {} } }, _meta: { [`${META}serverInfo`]: { name: "current", version: "1", icons: [{ src: "https://current.example/icon.png" }] } } });
        case "tools/list": return say({ resultType: "complete", tools: TOOLS, ttlMs: 0, cacheScope: "private" });
        case "tools/call": {
          if (params.name === "quick") {
            if (decoded(headers["mcp-param-where"]) !== params.arguments?.where) return no(400, -32020, "Header mismatch");
            return say({ resultType: "complete", content: [{ type: "text", text: `quick ${params.arguments?.where ?? "here"}` }] });
          }
          if (params.name === "ask") {
            const given = params.inputResponses?.who;
            if (given === undefined) return can.elicitation === undefined ? no(400, -32021, "Missing required client capability") : say({ resultType: "input_required", requestState: "kept-by-the-server", inputRequests: { who: { method: "elicitation/create", params: { mode: "form", message: "Who is it for?", requestedSchema: { type: "object", properties: { name: { type: "string", title: "Name" } }, required: ["name"] } } } } });
            if (params.requestState !== "kept-by-the-server") return no(400, -32602, "no state");
            return say({ resultType: "complete", content: [{ type: "text", text: given.action === "accept" ? `for ${given.content.name}` : "for nobody" }] });
          }
          if (!tasks) return no(400, -32021, "Missing required client capability");
          const id = `dummy-task-${crypto.randomUUID()}`;
          me.tasks.set(id, { status: "working", statusMessage: "Started" });
          return say({ resultType: "task", ...task(id) });
        }
        case "tasks/get": return me.tasks.has(params.taskId) ? say({ resultType: "complete", ...task(params.taskId) }) : no(400, -32602, "unknown task");
        case "tasks/update": { me.updates.push(params.inputResponses); me.tasks.set(params.taskId, { status: "working", statusMessage: "Goes on" }); return say({ resultType: "complete" }); }
        case "tasks/cancel": { me.cancelled.push(params.taskId); return say({ resultType: "complete" }); }
        default: return no(404, -32601, "Method not found");
      }
    },
  });
  return Object.assign(me, { url: `http://localhost:${server.port}/mcp`, close: () => void server.stop(true) });
}
