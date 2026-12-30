// A plugin's remote MCP server (`mcpServers` entry of `type: "http"`, spec §5.3, §6.7): the core is its MCP client, over
// the Streamable HTTP transport, for the bots' sessions (PluginMcp opens it as it opens a `host` or `stdio` server).
// Before this, such a server was accepted and shown on the OK card and never listed: a pasted MCP URL (`wrap mcp-url`)
// or a wrapped Claude plugin's http server silently never appeared.
//
// * **Where it reaches:** only the entry's own `url`, the host its OK named (§5.3: "the host of every field whose format
//   is `url`, an `http` server's `url`", listed on the OK card as a network host), through the core's pinned fetch
//   (the keyed fetch's rules): the name resolved once and connected to by the address checked, never an environment
//   proxy. A name that resolves to a loopback or private address is refused unless the name says it's local
//   (`localhost`, `*.local`), as §5.3 says for a plugin's hosts; plain `http:` only to such a local name. Redirects
//   are refused (a server that moved is the user's to paste again), so nothing reaches a host the OK didn't name.
// * **Its `url` and `headers`** may name the plugin's settings and secrets (`${setting:…}`, `${secret:…}`), filled at
//   each open from the user's values, never logged; `${secretFile:…}` names no file here (there is no process) and is
//   refused.
// * **The transport:** each JSON-RPC message is a POST of JSON, `Accept: application/json, text/event-stream`; the
//   answer is JSON or an event stream whose `data:` lines are messages; a notification's is 202 with no body. The
//   session id the server gives at `initialize` (`Mcp-Session-Id`) goes on every later request with the protocol
//   version; a 404 on a session means it ended, so the channel closes and the next use opens a new one. A failed
//   request answers its id with an error (the reason, never the URL's secret parts), so the caller isn't left waiting.
//   `close` ends the session (a DELETE, best effort) and aborts what is in flight.
// * **A sign-in** (`agent/mcp/connector-sign-in.ts`): a server whose entry authorizes itself with no header of its own gets the
//   person's sign-in as its bearer, renewed when it nears its end; a 401 renews it once and asks again, and one that only the
//   person can help with answers the caller in a sentence. A server that takes a plain key goes on as it was.
// * **Limits:** a message is at most `HTTP_MCP_MESSAGE_MAX` bytes; a longer answer fails its request.
import { parseInterpolation, interpolate } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { McpChannel, PluginHost } from "../contracts/plugin-host";
import type { Contribution, PluginRegistry } from "../contracts/plugin-registry";
import type { Secret } from "../contracts/secret-store";
import type { ConnectorAuth, ConnectorSignIns, ConnectorApp } from "../agent/mcp/connector-sign-in";
import { currentHeaders } from "../agent/mcp/current-protocol";
import { localHostName, type PlatformFetch } from "../plugin-host/pinned-fetch";

/** The most one message (a JSON answer, or one event's data) may hold. */
export const HTTP_MCP_MESSAGE_MAX = 8 * 1024 * 1024;

/** How long the messages after "initialized" wait for the server's answer to it. */
const GREETED_WAIT_MS = 3_000;

/** A plugin's http entry as its manifest gives it. */
interface HttpEntry {
  type: "http";
  name?: string;
  url: string;
  headers?: Record<string, string>;
  oauth?: { clientId: string; clientSecret?: string; scopes?: string[]; issuer: string; callbackPort?: number; callbackHost?: "localhost" };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface HttpMcpOptions {
  registry: Pick<PluginRegistry, "entries" | "get">;
  /** The plugin's own settings: a device value wins over the account's. */
  settings(pluginId: string): { account: Record<string, unknown>; device: Record<string, unknown> };
  /** The plugin's own secrets. */
  secrets(pluginId: string): { get(name: string): Promise<{ value: Secret } | null> };
  /** The core's pinned fetch for a public host (`pinnedFetch()`), and one that may reach a local-named host's private
   *  address (`pinnedFetch(seam, { localNames: true })`). */
  fetch: PlatformFetch;
  localFetch: PlatformFetch;
  /** The servers' OAuth sign-ins; without it a server that wants one is refused as before. */
  signIns?: Pick<ConnectorSignIns, "auth">;
  log?(line: string): void;
}

/** How long a server that has had too many requests wants to be left alone, where it says so in seconds. */
const asksToWait = (after: string | null): string => (after !== null && /^\d{1,6}$/.test(after.trim()) ? ` and asks to wait ${Number(after)} s` : "");

/** Opens a plugin's `http` MCP servers as channels, for PluginMcp (`PluginMcpOptions.http`). */
export class HttpMcpOpener implements Pick<PluginHost, "openMcp"> {
  readonly #o: HttpMcpOptions;
  constructor(o: HttpMcpOptions) {
    this.#o = o;
  }

  async openMcp(pluginId: string, server: string): Promise<McpChannel> {
    const nameOf = (c: Contribution) => (c.value as { name?: string }).name ?? c.entryId ?? c.ref.split("/").pop()!;
    const c = this.#o.registry.entries("mcpServers").find((e) => e.pluginId === pluginId && e.state === "active" && isObject(e.value) && e.value.type === "http" && nameOf(e) === server);
    if (c === undefined) throw new ContractError("not_installed", `${pluginId} has no http MCP server ${server} here`);
    const entry = c.value as HttpEntry;
    if (typeof entry.url !== "string") throw new ContractError("invalid", `${pluginId}'s MCP server ${server} has no url`);
    // The secrets it names, fetched now and kept only in the filled values.
    const names = new Set<string>();
    for (const v of [entry.url, ...Object.values(entry.headers ?? {}), ...(entry.oauth === undefined ? [] : [entry.oauth.clientId, entry.oauth.clientSecret ?? ""])]) {
      const parsed = parseInterpolation(v);
      if (!parsed.ok) throw new ContractError("invalid", `${pluginId}'s MCP server ${server}: ${parsed.error}`);
      for (const p of parsed.parts) {
        if (p.kind === "secretFile") throw new ContractError("invalid", `${pluginId}'s MCP server ${server} is remote: \${secretFile:${p.key}} names a file only a local program reads; use \${secret:${p.key}}`);
        if (p.kind === "secret") names.add(p.key);
      }
    }
    const store = this.#o.secrets(pluginId);
    const secrets = new Map<string, string>();
    for (const name of names) {
      const v = await store.get(name);
      if (v !== null) secrets.set(name, v.value.reveal());
    }
    const settings = this.#o.settings(pluginId);
    const fill = {
      plugin: "", data: "",
      setting: (k: string) => {
        const v = Object.prototype.hasOwnProperty.call(settings.device, k) ? settings.device[k] : Object.prototype.hasOwnProperty.call(settings.account, k) ? settings.account[k] : undefined;
        return v === undefined || v === null ? undefined : String(v);
      },
      secret: (k: string) => secrets.get(k),
    };
    // An app of the person's own that isn't there yet: nothing is asked of the service, which would only refuse.
    const appId = /^\$\{setting:(.+)\}$/.exec(entry.oauth?.clientId ?? "")?.[1];
    if (appId !== undefined && (fill.setting(appId) ?? "").trim() === "") {
      const title = (this.#o.registry.get(pluginId)?.manifest?.settings as Record<string, { title?: unknown }> | undefined)?.[appId]?.title;
      throw new ContractError("failed", `${pluginId}'s MCP server ${server} waits for ${typeof title === "string" ? title : appId}: the steps on its page say where it comes from`, { unset: appId });
    }
    let url: URL;
    let headers: Record<string, string>;
    let app: ConnectorApp | undefined;
    try {
      url = new URL(interpolate(entry.url, fill));
      headers = Object.fromEntries(Object.entries(entry.headers ?? {}).map(([k, v]) => [k, interpolate(v, fill)]));
      const o = entry.oauth, secret = /^\$\{secret:(.+)\}$/.exec(o?.clientSecret ?? "")?.[1];
      // A secret nobody entered is none: many apps have none.
      if (o !== undefined) app = { clientId: interpolate(o.clientId, fill).trim(), issuer: o.issuer, ...(o.scopes === undefined ? {} : { scopes: o.scopes }), ...(o.callbackPort === undefined ? {} : { callbackPort: o.callbackPort }), ...(o.callbackHost === undefined ? {} : { callbackHost: o.callbackHost }), ...(secret !== undefined && secrets.has(secret) ? { secret: secrets.get(secret)! } : {}) };
    } catch (err) {
      // Which value is missing, never the values.
      const why = err instanceof Error ? err.message : "its url or headers don't fill", unset = /^(?:secret|setting) (\S+) is not set$/.exec(why)?.[1];
      throw new ContractError("failed", `${pluginId}'s MCP server ${server} can't open: ${why}`, unset === undefined ? undefined : { unset });
    } finally {
      secrets.clear();
    }
    const local = localHostName(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      throw new ContractError("refused", `${pluginId}'s MCP server ${server}: only https reaches a remote server (plain http only a local name such as localhost)`);
    }
    if (url.username !== "" || url.password !== "") throw new ContractError("refused", `${pluginId}'s MCP server ${server}: its url carries a user name or password`);
    const auth = this.#o.signIns?.auth(pluginId, server, url.toString(), headers, app);
    return new HttpChannel({ url, headers, ...(auth === undefined ? {} : { auth }), fetch: local ? this.#o.localFetch : this.#o.fetch, label: `${pluginId}/${server}`, ...(this.#o.log ? { log: this.#o.log } : {}) });
  }
}

/** The request wasn't sent: the person has to sign in first, or their sign-in can't be renewed now. */
class SignInFirst extends Error {}

/** One session with a remote MCP server. */
class HttpChannel implements McpChannel {
  readonly #listeners = new Set<(m: Record<string, unknown>) => void>();
  readonly #inFlight = new Set<AbortController>();
  #session: string | undefined;
  #version: string | undefined;
  #closed = false;
  /** The "initialized" on its way, until the server has it. */
  #greeted: Promise<void> | undefined;

  constructor(private readonly o: { url: URL; headers: Record<string, string>; auth?: ConnectorAuth; fetch: PlatformFetch; label: string; log?: (line: string) => void }) {}

  get closed(): boolean {
    return this.#closed;
  }

  onMessage(fn: (message: Record<string, unknown>) => void): Unsubscribe {
    this.#listeners.add(fn);
    return () => void this.#listeners.delete(fn);
  }

  send(message: Record<string, unknown>, _as?: Caller): void {
    if (this.#closed) return;
    // Each message is a request of its own, so the one sent later may arrive first. A server takes nothing before "initialized": what
    // follows waits until the server has answered it. One that doesn't answer it holds the rest up for no longer than `GREETED_WAIT_MS`.
    if (message.method === "notifications/initialized") {
      let late: ReturnType<typeof setTimeout> | undefined;
      const greeted = Promise.race([this.#post(message), new Promise<void>((done) => { late = setTimeout(done, GREETED_WAIT_MS); })]).finally(() => {
        clearTimeout(late);
        if (this.#greeted === greeted) this.#greeted = undefined;
      });
      this.#greeted = greeted;
      return;
    }
    if (this.#greeted === undefined) return void this.#post(message);
    void this.#greeted.then(() => (this.#closed ? undefined : this.#post(message)));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const a of this.#inFlight) a.abort();
    this.#inFlight.clear();
    if (this.#session !== undefined) {
      const headers = this.#headers(false);
      void (async () => {
        const bearer = await this.o.auth?.token();
        if (bearer !== undefined) headers.set("authorization", `Bearer ${bearer}`);
        await this.o.fetch(this.o.url.toString(), { method: "DELETE", headers, redirect: "manual" });
      })().catch(() => undefined);
    }
  }

  #deliver(m: unknown): void {
    if (Array.isArray(m)) {
      for (const x of m) this.#deliver(x);
      return;
    }
    if (!isObject(m) || this.#closed) return;
    // The protocol version the server agreed, for the requests after the handshake.
    if (isObject(m.result) && typeof m.result.protocolVersion === "string") this.#version = m.result.protocolVersion;
    for (const fn of this.#listeners) fn(m);
  }

  #headers(post: boolean): Headers {
    const h = new Headers(this.o.headers);
    if (post) {
      h.set("content-type", "application/json");
      h.set("accept", "application/json, text/event-stream");
    }
    if (this.#session !== undefined) h.set("mcp-session-id", this.#session);
    if (this.#version !== undefined) h.set("mcp-protocol-version", this.#version);
    return h;
  }

  /** A failed request answers its own id, so the caller hears why at once. */
  #fail(message: Record<string, unknown>, why: string): void {
    if (message.id === undefined || message.method === undefined) {
      this.o.log?.(`http MCP ${this.o.label}: ${why}`);
      return;
    }
    this.#deliver({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: why } });
  }

  async #post(message: Record<string, unknown>): Promise<void> {
    const abort = new AbortController();
    this.#inFlight.add(abort);
    try {
      let bearer: string | undefined;
      const ask = async (): Promise<Response> => {
        try {
          bearer = await this.o.auth?.token();
        } catch (err) {
          throw new SignInFirst(err instanceof Error ? err.message : "its sign-in is missing");
        }
        const headers = this.#headers(true);
        for (const [k, v] of Object.entries(currentHeaders(message) ?? {})) headers.set(k, v);
        if (bearer !== undefined) headers.set("authorization", `Bearer ${bearer}`);
        return this.o.fetch(this.o.url.toString(), { method: "POST", headers, body: JSON.stringify(message), redirect: "manual", signal: abort.signal });
      };
      let res = await ask();
      // Which protocol it speaks is asked before anybody signed in: a no to that alone says nothing yet, some servers greet and list for anybody.
      const greeting = message.method === "server/discover" && bearer === undefined;
      if (res.status === 401 && this.o.auth !== undefined && !greeting) {
        const said = await this.o.auth.refused(bearer, res.headers.get("www-authenticate"));
        if (said !== undefined) {
          await res.body?.cancel().catch(() => undefined);
          if (!said.retry) return this.#fail(message, said.why);
          res = await ask();
          // Refused with the newer one too: the person has to sign in again.
          const again = res.status === 401 ? await this.o.auth.refused(bearer, res.headers.get("www-authenticate")) : undefined;
          if (again !== undefined) {
            await res.body?.cancel().catch(() => undefined);
            return this.#fail(message, again.retry ? "the server refused the person's sign-in; try again later" : again.why);
          }
        }
      }
      if (res.status === 403 && this.o.auth !== undefined) {
        const why = await this.o.auth.scopeMissing(res.headers.get("www-authenticate"));
        if (why !== undefined) {
          await res.body?.cancel().catch(() => undefined);
          return this.#fail(message, why);
        }
      }
      // Without a bearer it says nothing: some servers answer the handshake, or their list, to anybody.
      if (res.ok && bearer !== undefined) this.o.auth?.accepted();
      const session = res.headers.get("mcp-session-id");
      if (session !== null && session !== "") this.#session = session;
      if (res.status === 202 || res.status === 204) return void (await res.body?.cancel().catch(() => undefined));
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        return this.#fail(message, `the server answered a redirect (${res.status}), which a plugin's server doesn't follow: the OK named this url's host only`);
      }
      if (res.status === 404 && this.#session !== undefined) {
        // Its session ended: this channel goes, and the next use opens a new one.
        await res.body?.cancel().catch(() => undefined);
        this.#fail(message, "the server ended its session");
        this.close();
        return;
      }
      if (!res.ok) {
        // A server of the current protocol says what is wrong in the body (an unknown method, a version it doesn't speak).
        const said = currentHeaders(message) === undefined ? undefined : errorOf(await readCapped(res).catch(() => undefined));
        if (said !== undefined) return this.#deliver({ jsonrpc: "2.0", id: message.id, error: said });
        await res.body?.cancel().catch(() => undefined);
        return this.#fail(message, res.status === 401 || res.status === 403 ? `the server refused the request (${res.status}): its key or sign-in is missing or wrong` : `the server answered ${res.status}${res.status === 429 ? asksToWait(res.headers.get("retry-after")) : ""}`);
      }
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      if (type.includes("text/event-stream")) return await this.#events(res, message);
      const text = await readCapped(res);
      if (text === undefined) return this.#fail(message, `the server's answer was over ${HTTP_MCP_MESSAGE_MAX} bytes`);
      if (text.trim() === "") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return this.#fail(message, "the server's answer isn't JSON");
      }
      this.#deliver(parsed);
    } catch (err) {
      if (abort.signal.aborted) return;
      if (err instanceof SignInFirst) return this.#fail(message, err.message);
      const name = err instanceof Error ? err.name : "";
      const code = (err as { code?: unknown } | null)?.code;
      this.#fail(message, name === "PinnedFetchRefused" ? (err as Error).message : `the server couldn't be reached${typeof code === "string" ? ` (${code})` : ""}`);
    } finally {
      this.#inFlight.delete(abort);
    }
  }

  /** An event stream: each event's `data:` lines joined are one message. */
  async #events(res: Response, message: Record<string, unknown>): Promise<void> {
    const reader = res.body?.getReader();
    if (reader === undefined) return;
    const decoder = new TextDecoder();
    let buffer = "";
    let data: string[] = [];
    let size = 0;
    const flush = () => {
      if (data.length === 0) return;
      const text = data.join("\n");
      data = [];
      size = 0;
      try {
        this.#deliver(JSON.parse(text));
      } catch {
        // An event that isn't a message (a comment, a keep-alive) is skipped.
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line === "") flush();
        else if (line.startsWith("data:")) {
          const piece = line.slice(5).replace(/^ /, "");
          size += piece.length;
          if (size > HTTP_MCP_MESSAGE_MAX) {
            await reader.cancel().catch(() => undefined);
            return this.#fail(message, `the server's answer was over ${HTTP_MCP_MESSAGE_MAX} bytes`);
          }
          data.push(piece);
        }
      }
      if (buffer.length > HTTP_MCP_MESSAGE_MAX) {
        await reader.cancel().catch(() => undefined);
        return this.#fail(message, `the server's answer was over ${HTTP_MCP_MESSAGE_MAX} bytes`);
      }
    }
    flush();
  }
}

/** The JSON-RPC error a refused request's body holds. */
function errorOf(text: string | undefined): Record<string, unknown> | undefined {
  try {
    const m = JSON.parse(text ?? "") as unknown;
    return isObject(m) && isObject(m.error) && typeof m.error.code === "number" ? m.error : undefined;
  } catch {
    return undefined;
  }
}

/** A body read whole, or undefined past the cap. */
async function readCapped(res: Response): Promise<string | undefined> {
  const reader = res.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > HTTP_MCP_MESSAGE_MAX) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
