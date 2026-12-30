// Run first in a session's thread (`Worker`'s `preload`): every request goes to the test's own server on loopback, which hears the address it
// was made for, and nothing goes anywhere else.
const PORT = process.env.LED_PORT;
const plain = globalThis.fetch;
globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const asked = input instanceof Request ? input.url : String(input);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("x-asked", asked);
  const u = new URL(asked);
  return plain(`http://127.0.0.1:${PORT}${u.pathname}${u.search}`, { ...init, headers });
}, plain) as typeof fetch;
export {};
