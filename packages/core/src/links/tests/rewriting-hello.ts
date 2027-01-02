import { decode, encode } from "../codec";
import { FrameReader, frame } from "../frames";
import type { WireConn, WireEndpoint } from "../wire";

/** A wire that changes the hello this device sends after it has signed it, as someone on the path (or a client lying
 *  about itself) would: `change` gets the record the hello carries. */
export function rewritingHello(inner: WireEndpoint, change: (device: Record<string, unknown>, hello: Record<string, unknown>) => void, /** What the other side answered. */ heard?: (message: unknown) => void): WireEndpoint {
  return new Proxy(inner, {
    get(target, prop) {
      if (prop !== "dial") {
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      }
      return async (...args: Parameters<WireEndpoint["dial"]>) => {
        const conn = await target.dial(...args);
        return new Proxy(conn, {
          get(c, p) {
            if (p !== "openStream") {
              const v = Reflect.get(c, p, c);
              return typeof v === "function" ? v.bind(c) : v;
            }
            return (...a: Parameters<WireConn["openStream"]>) => {
              const stream = c.openStream(...a);
              let first = true;
              return new Proxy(stream, {
                get(st, sp) {
                  if (sp === "onData" && heard !== undefined) {
                    const frames = new FrameReader();
                    return (fn: (chunk: Uint8Array) => void) => st.onData((chunk) => { for (const body of frames.push(chunk)) heard(decode(body)); fn(chunk); });
                  }
                  if (sp !== "write") {
                    const v = Reflect.get(st, sp, st);
                    return typeof v === "function" ? v.bind(st) : v;
                  }
                  return (chunk: Uint8Array) => {
                    if (!first) return st.write(chunk);
                    first = false;
                    const body = new FrameReader().push(chunk)[0]!;
                    const message = decode(body) as unknown[];
                    change((message[1] as { device: Record<string, unknown> }).device, message[1] as Record<string, unknown>);
                    return st.write(frame(encode(message)));
                  };
                },
              });
            };
          },
        });
      };
    },
  });
}

/** A wire that tells what this device sends on the streams it opens: each message's name, in order. */
export function hearingSent(inner: WireEndpoint, sent: (name: string) => void): WireEndpoint {
  const bound = <T extends object>(on: T, prop: string, use: (v: (...a: never[]) => unknown) => unknown): T => new Proxy(on, {
    get(t, p) {
      const v: unknown = Reflect.get(t, p, t);
      if (typeof v !== "function") return v;
      return p === prop ? use(v.bind(t)) : v.bind(t);
    },
  });
  return bound(inner, "dial", (dial) => async (...a: never[]) => bound((await dial(...a)) as WireConn, "openStream", (open) => (...b: never[]) => {
    const frames = new FrameReader();
    return bound(open(...b) as object, "write", (write) => (chunk: never) => {
      for (const f of frames.push(chunk)) sent((decode(f) as [string])[0]);
      return write(chunk);
    });
  }));
}
