// A page or a screen of one of the person's environments on a phone that is linked to another (the coordinator's ruling of 2026-12-24: a phone is one more
// environment with fewer features, so it sees them too). The phone's calls go there through the one door (`browser.stream`, `screen.watch` and the rest, with
// `computer`); this is the way of what is live, both halves of it:
//
//   where it is        its viewer is that phone behind the environment the call came through (`viewerOf`: `<phone>@<environment>`), a viewer of its own beside
//                      that environment's own app and its other phones. A stream opened to it goes to the environment, and says for whom (`for`).
//   the phone's folder  an environment that isn't linked to the phone opens `files.phone` to the one that is, the same way (`tree/phone-link.ts`).
//   where the phone is  such a stream is opened to the phone in turn, and what each side says is passed on as it is: the pictures, the acknowledgements that pace
//                      them, the person's input, the cursor. Nothing is held here beyond what the phone hasn't taken yet, which its own window bounds.
//
// Everything else of the transport is as it was: the parts that show a page or a screen are given this in its place.
import { BROWSER_INPUT_LABEL, PHONE_FILES_LABEL, SCREEN_CONTROL_LABEL, SCREEN_STREAM_LABEL, type LinkView } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { Link, LinkStream, LinkTransport } from "../contracts/link-transport";
import type { MethodContext } from "../rpc/handler";
import { STREAM_LINK_LABEL } from "../browser/stream";

/** What an environment opens to a viewer, and what a viewer opens to it. */
const SHOWS: ReadonlySet<string> = new Set([STREAM_LINK_LABEL, SCREEN_STREAM_LABEL, PHONE_FILES_LABEL]);
const PRESSES: ReadonlySet<string> = new Set([BROWSER_INPUT_LABEL, SCREEN_CONTROL_LABEL]);
type Meta = Record<string, unknown> & { for?: unknown; stream?: unknown };
const metaOf = (meta: unknown): Meta => (meta !== null && typeof meta === "object" ? { ...(meta as Meta) } : {});

const behind = (viewer: string): { phone: string; environment: string } | undefined => {
  const at = viewer.indexOf("@");
  return at < 0 ? undefined : { phone: viewer.slice(0, at), environment: viewer.slice(at + 1) };
};
/** Who watches: the device whose link the call came on, or the phone behind it that asked. Never from the call's own words. */
export function viewerOf(ctx: Pick<MethodContext, "caller" | "from">): string | undefined {
  const { caller: c, from } = ctx, own = c.kind === "peer" || c.kind === "user" ? c.device : undefined;
  return from === undefined ? own : from.phone === true && c.kind === "user" && c.device !== undefined ? `${c.device}@${from.device}` : from.device;
}

/** Both directions of a stream, as they come. */
function join(a: LinkStream, b: LinkStream, done: () => void): void {
  let open = true;
  const one = (from: LinkStream, to: LinkStream): void => {
    from.onData((bytes) => { to.write(bytes).catch(() => from.abort("the other side of this stream is gone")); });
    from.onEnd((err) => { if (err === undefined) to.end(); else to.abort(err.message.slice(0, 200)); if (open) { open = false; done(); } });
  };
  one(a, b);
  one(b, a);
}

export class ThroughHere {
  /** The viewers behind an environment whose own link runs through a relay. */
  readonly #relayed = new Set<string>();
  readonly #viewers = new Set<string>();
  /** The streams passed on to a phone here, by `<phone>|<stream>`: the environment each is from. */
  readonly #passed = new Map<string, string>();

  constructor(private readonly o: { transport: LinkTransport; /** Whether this is a phone of the person's. */ phone(device: string): boolean; log?(line: string): void }) {
    // (Passed on also where no browser or no screen of this environment's own takes them.)
    for (const label of [...SHOWS, ...PRESSES]) this.#onStream(label, (stream) => stream.abort("nothing here takes that stream"));
  }

  /** The viewer's link to the environment it is linked to runs through a relay, as that one says. */
  relayed(viewer: string, on: boolean): void { if (on) this.#relayed.add(viewer); else this.#relayed.delete(viewer); }

  /** The links, with the phones behind them as peers of their own. */
  get transport(): LinkTransport { return this.#wrapped; }
  readonly #wrapped: LinkTransport = new Proxy({} as LinkTransport, {
    get: (_none, name) => {
      if (name === "connect") return this.#connect;
      if (name === "onStream") return this.#onStream;
      if (name === "watch") return this.#watch;
      const v = Reflect.get(this.o.transport, name, this.o.transport) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(this.o.transport) : v;
    },
  });

  #view(viewer: string, view: LinkView): LinkView { return { ...view, peer: viewer, ...(this.#relayed.has(viewer) ? { path: "relay" as const } : {}) }; }

  readonly #connect = async (peer: string, opts?: { signal?: AbortSignal }): Promise<Link> => {
    const who = behind(peer);
    if (who === undefined) return this.o.transport.connect(peer, opts);
    const link = await this.o.transport.connect(who.environment, opts);
    this.#viewers.add(peer);
    return {
      peer, view: () => this.#view(peer, link.view()),
      request: () => Promise.reject(new ContractError("refused", "a phone behind another environment is asked nothing from here")), notify: () => {},
      openStream: (label, priority, meta) => link.openStream(label, priority, { ...metaOf(meta), for: who.phone }),
    };
  };

  readonly #watch = (fn: (view: LinkView) => void): Unsubscribe => this.o.transport.watch((view) => {
    fn(view);
    for (const v of [...this.#viewers]) if (behind(v)!.environment === view.peer) { fn(this.#view(v, view)); if (!view.up) { this.#viewers.delete(v); this.#relayed.delete(v); } }
  });

  readonly #onStream = (label: string, fn: (stream: LinkStream, meta: unknown, from: string) => void): Unsubscribe => this.o.transport.onStream(label, (stream, raw, from) => {
    const { for: whose, ...meta } = metaOf(raw);
    if (typeof whose === "string") {
      if (PRESSES.has(label)) return fn(stream, meta, `${whose}@${from}`);
      // The phone's folder: asked for by one of the person's computers only, and only while the phone is linked here (nothing is dialled for it).
      if (label === PHONE_FILES_LABEL && (this.o.phone(from) || !this.o.transport.links().some((v) => v.up && v.peer === whose))) return stream.abort("that phone isn't linked here");
      if (SHOWS.has(label) && this.o.phone(whose)) return void this.#toPhone(label, stream, meta, from, whose);
      return stream.abort("nothing here takes that stream");
    }
    const environment = PRESSES.has(label) && typeof meta.stream === "string" ? this.#passed.get(`${from}|${meta.stream}`) : undefined;
    if (environment === undefined) return fn(stream, raw, from);
    void this.o.transport.connect(environment).then((link) => join(stream, link.openStream(label, stream.priority, { ...meta, for: from }), () => {}), (err: unknown) => stream.abort(said(err)));
  });

  async #toPhone(label: string, stream: LinkStream, meta: Meta, environment: string, phone: string): Promise<void> {
    const key = `${phone}|${String(meta.stream)}`;
    if (typeof meta.stream === "string") this.#passed.set(key, environment);
    try {
      const link = await this.o.transport.connect(phone);
      join(stream, link.openStream(label, stream.priority, meta), () => this.#passed.delete(key));
    } catch (err) {
      this.#passed.delete(key);
      stream.abort(said(err));
      this.o.log?.(`a stream of another environment didn't reach the phone: ${said(err)}`);
    }
  }
}

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** The person asked for another environment's page or screen, and the call wasn't taken there: that one's MOSS is older, or it isn't theirs (any more). */
export function onlyHere(asked: string | undefined, self: string | undefined): void {
  if (asked !== undefined && self !== undefined && asked.toLowerCase() !== self.toLowerCase()) throw new ContractError("refused", `${asked} can't be shown from here. If it is one of your environments, update MOSS on it.`, { about: "environment" });
}
