// Run first in a session's thread (`Worker`'s `preload`): the two makers' addresses lead to the test's stand-in on loopback, and no request
// or socket goes anywhere else.
const PORT = process.env.STAND_IN_PORT;
const led = (url: string, scheme: string): string => {
  const u = new URL(url);
  if (u.hostname !== "api.openai.com" && u.hostname !== "api.grok.com") throw new Error(`nothing leaves this test: ${u.hostname}`);
  return `${scheme}://127.0.0.1:${PORT}${u.pathname}${u.search}`;
};
const Plain = globalThis.WebSocket, plain = globalThis.fetch;
globalThis.WebSocket = class extends Plain {
  constructor(url: string | URL, init?: never) { super(led(String(url), "ws"), init); }
} as typeof WebSocket;
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => plain(led(input instanceof Request ? input.url : String(input), "http"), init), plain) as typeof fetch;
