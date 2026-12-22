// TEST-ONLY: stands in for the local model's engine (`llama-server`): its port, its key, `/health`, `/props` and a streamed chat answer.
// It writes each request to FAKE_LOG, so a test sees what the model would be given. No model, no network.
//   "read <path>"  asks for a Read of that path; after a tool result it answers with the result's first line
//   anything else  answers "Local: <the last line asked>"
import { createServer } from "node:http";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const key = process.env.LLAMA_API_KEY;
const say = (line) => appendFileSync(process.env.FAKE_LOG, `${line}\n`);
say(`start ${process.pid}`);
const chunk = (delta, finish = null) => ({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] });
const textOf = (c) => typeof c === "string" ? c : (c ?? []).map((p) => p.text ?? `[${p.type}]`).join("\n");

const server = createServer(async (req, res) => {
  if (req.url === "/health") return void res.end("{}");
  if (req.headers.authorization !== `Bearer ${key}`) { res.statusCode = 401; return void res.end("{}"); }
  if (req.url === "/props") return void res.end("{}");
  let body = "";
  for await (const part of req) body += part;
  say(`ask ${body}`);
  const { messages } = JSON.parse(body);
  const last = messages.at(-1);
  const text = textOf(last.content);
  const send = (value) => res.write(`data: ${typeof value === "string" ? value : JSON.stringify(value)}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  const read = last.role === "tool" ? null : /read (\S+)\s*$/.exec(text) ?? /Read (\S+) to see it/.exec(text);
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
