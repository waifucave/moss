// A stand-in for a maker's Responses API on loopback, both ways of it: ordinary requests answered as a stream, and the WebSocket mode, where a
// connection remembers its last answer and takes only what is new after it. No key and no maker is real.
type Body = Record<string, unknown> & { input: unknown[]; previous_response_id?: string };
export interface Asked { over: "ws" | "http"; body: Body; bytes: number; key: string; conn?: number }
type Fate = "answer" | "refuse" | "close-first" | "close-middle" | "hold" | "error" | "silent";

/** What it was asked, and what happens to the next requests on its sockets. */
export class ResponsesStandIn {
  constructor(public accepts: (key: string) => boolean = () => true) {}
  readonly asked: Asked[] = [];
  readonly shakes: { path: string; key: string }[] = [];
  open = 0;
  conns = 0;
  /** What becomes of each handshake (`refuse`) and each request on a socket, in turn; then `answer`. */
  fates: Fate[] = [];
  /** The tool calls still to answer with, one a request, and what each asks. */
  calls = 0;
  call = { name: "Look", arguments: "{\"at\":1}" };
  /** Sends the rest of each answer a `hold` left standing. */
  goOn(): void { for (const f of this.#held.splice(0)) f(); }
  readonly #held: (() => void)[] = [];
  #n = 0;
  readonly server = Bun.serve<{ id: number; last?: string }>({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req, srv) => {
      const key = req.headers.get("authorization") ?? req.headers.get("api-key") ?? "";
      const u = new URL(req.url);
      if (req.headers.get("upgrade") === "websocket") {
        this.shakes.push({ path: u.pathname + u.search, key });
        if (!this.accepts(key)) return new Response("no", { status: 401 });
        if (this.fates[0] === "refuse") { this.fates.shift(); return new Response("no", { status: 426 }); }
        return srv.upgrade(req, { data: { id: ++this.conns } }) ? undefined : new Response("?", { status: 400 });
      }
      if (!this.accepts(key)) return Response.json({ error: { message: "no" } }, { status: 401 });
      const text = await req.text();
      this.asked.push({ over: "http", body: JSON.parse(text) as Body, bytes: Buffer.byteLength(text), key });
      return new Response(this.events().map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open: () => void this.open++,
      close: () => void this.open--,
      message: (ws, m) => {
        const text = String(m);
        const { type: _type, ...body } = JSON.parse(text) as Body;
        this.asked.push({ over: "ws", body: body as Body, bytes: Buffer.byteLength(text), key: "", conn: ws.data.id });
        const fate = this.fates.shift() ?? "answer";
        if (fate === "silent") return;
        if (fate === "close-first") return ws.close(1011, "gone");
        if (fate === "error") return void ws.send(JSON.stringify({ type: "error", status: 500, error: { code: "server_error", message: "your words: SECRET" } }));
        if (body.previous_response_id !== undefined && body.previous_response_id !== ws.data.last) return void ws.send(JSON.stringify({ type: "error", status: 400, error: { code: "previous_response_not_found", message: "?" } }));
        const events = this.events();
        const upTo = fate === "answer" ? events.length : 3;
        for (const e of events.slice(0, upTo)) ws.send(JSON.stringify(e));
        if (fate === "close-middle") return ws.close(1011, "gone");
        if (fate === "hold") this.#held.push(() => { for (const e of events.slice(upTo)) ws.send(JSON.stringify(e)); });
        ws.data.last = (events[0] as unknown as { response: { id: string } }).response.id;
      },
    },
  });

  events(): { type: string }[] {
    const n = ++this.#n, id = `resp_${n}`;
    const item = this.calls > 0
      ? (this.calls--, { id: `fc_${n}`, type: "function_call", status: "completed", call_id: `call_${n}`, ...this.call })
      : { id: `msg_${n}`, type: "message", status: "completed", role: "assistant", content: [{ type: "output_text", text: `answer ${n}`, annotations: [] }] };
    const piece = item.type === "message"
      ? { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: `answer ${n}` }
      : { type: "response.function_call_arguments.delta", item_id: item.id, output_index: 0, delta: this.call.arguments };
    return [
      { type: "response.created", response: { id, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", ...(item.type === "message" ? { content: [] } : { arguments: "" }) } },
      piece,
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: { id, status: "completed", output: [item], usage: { input_tokens: 9, output_tokens: 3 } } },
    ] as never;
  }
}

