// TEST-ONLY: stands in for the local model's engine (`llama-server`): its port, its key, `/health`, `/props` and a streamed chat answer.
// It writes each request to FAKE_LOG, so a test sees what the model would be given. No model, no network.
//   "read <path>"  asks for a Read of that path; after a tool result it answers with the result's first line
//   FAKE_WINDOW    a request longer than so many characters is refused as the real one refuses what its context doesn't hold
//   FAKE_LOADS     it is loading as long as this file is there
//   FAKE_SLOW      it reads this long (ms) before it answers
//   FAKE_DIES      it ends at its start and says this
//   FAKE_CRASH     it ends without a word when it is asked
//   anything else  answers "Local: <the last line asked>"
import { createServer } from "node:http";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const key = process.env.LLAMA_API_KEY;
const say = (line) => appendFileSync(process.env.FAKE_LOG, `${line}\n`);
say(`start ${process.pid}`);
if (process.env.FAKE_DIES) { process.stderr.write(`${process.env.FAKE_DIES}\n`); process.exit(1); }
const chunk = (delta, finish = null) => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
const textOf = (c) => typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? `[${p.type}]`).join("\n");

const server = createServer(async (req, res) => {
  if (req.url === "/health") { if (process.env.FAKE_LOADS && existsSync(process.env.FAKE_LOADS)) res.statusCode = 503; return void res.end("{}"); }
  if (req.headers.authorization !== `Bearer ${key}`) { res.statusCode = 401; return void res.end("{}"); }
  if (req.url === "/props") return void res.end("{}");
  let body = "";
  for await (const part of req) body += part;
  // Its slot, written to a file and brought back.
  const action = /^\/slots\/0\?action=(save|restore)$/.exec(req.url);
  if (action) {
    const { filename } = JSON.parse(body);
    say(`${action[1]} ${filename}`);
    if (action[1] === "save") writeFileSync(join(args[args.indexOf("--slot-save-path") + 1], filename), "read");
    return void res.end(JSON.stringify({ n_restored: 900 }));
  }
  say(`ask ${body}`);
  if (process.env.FAKE_CRASH) process.exit(9);
  if (process.env.FAKE_SLOW) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLOW)));
  const { messages } = JSON.parse(body);
  if (process.env.FAKE_WINDOW && JSON.stringify(messages).length > Number(process.env.FAKE_WINDOW)) {
    res.writeHead(400, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: { code: 400, message: "request (20000 tokens) exceeds the available context size (16384 tokens), try increasing it", type: "exceed_context_size_error", n_prompt_tokens: 20000, n_ctx: 16384 } }));
  }
  const last = messages.at(-1);
  const text = textOf(last.content);
  const send = (value) => res.write(`data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const read = last.role === "tool" ? null : /read (\S+)\s*$/.exec(text);
  if (read) {
    send(chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "Read", arguments: JSON.stringify({ file_path: read[1] }) } }] }));
    send(chunk({}, "tool_calls"));
  } else {
    const line = text.trim().split("\n");
    send(chunk({ role: "assistant", content: last.role === "tool" ? `It says: ${line[0]}` : `Local: ${line.at(-1)}` }));
    send(chunk({}, "stop"));
  }
  send({ id: "c1", object: "chat.completion.chunk", choices: [], usage: { prompt_tokens: Number(process.env.FAKE_TOKENS ?? 900), completion_tokens: 5 } });
  send("[DONE]");
  res.end();
});
server.listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
process.on("SIGTERM", () => { say("stop"); process.exit(0); });
