// A provider for the no-internet proof, on a runner: it speaks Anthropic's Messages call, streaming, and answers every message with one line of its
// own, so what answered is plain to see. It knows no key and keeps nothing.
//
//   bun scripts/ci/pretend-provider.ts <address> <port> <certificate.pem> <key.pem>
//
// The certificate is made for the run (a key goes over TLS only, to a provider out on the internet).
//
// `POST /refuse`: from then on every call is refused for its key, as a provider refuses a wrong one. `GET /asked`: the last words of each call.
const [hostname, port] = [process.argv[2] ?? "127.0.0.1", Number(process.argv[3] ?? 8080)];
let refusing = false;
const asked: string[] = [];
const last = (messages: { role: string; content: unknown }[]): string => {
  const c = messages.filter((m) => m.role === "user").at(-1)?.content;
  return typeof c === "string" ? c : ((c ?? []) as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text).join("\n");
};
Bun.serve({
  hostname, port,
  tls: { cert: Bun.file(process.argv[4] ?? ""), key: Bun.file(process.argv[5] ?? "") },
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/refuse") { refusing = true; return new Response("ok"); }
    if (path === "/asked") return Response.json(asked);
    if (!path.endsWith("/messages")) return Response.json({ type: "error", error: { type: "not_found_error", message: "not here" } }, { status: 404 });
    if (refusing) return Response.json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, { status: 401 });
    const body = (await req.json()) as { model: string; stream?: boolean; messages: { role: string; content: unknown }[] };
    asked.push(last(body.messages));
    const message = { id: `msg_${asked.length}`, type: "message", role: "assistant", model: body.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    const text = "This is your own model.";
    if (body.stream !== true) return Response.json({ ...message, content: [{ type: "text", text }], stop_reason: "end_turn" });
    const events: [string, unknown][] = [
      ["message_start", { type: "message_start", message }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } }],
      ["message_stop", { type: "message_stop" }],
    ];
    return new Response(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  },
});
console.log(`a pretend provider at https://${hostname}:${port}`);
