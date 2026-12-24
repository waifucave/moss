// What the PDF editor finds in its page as `mossReader`: the computer's own text recognition, reached through the plugin's half in the engine
// (host/read.ts). The editor speaks to it as it does to a Web Worker of its own: a page's pixels go in as a message, its lines of words come
// back as one. Only the page the person had read goes there, and only to this computer's engine.
import type { Reads } from "../host/read";

export interface HostReads {
  about(): Promise<Reads | undefined>;
  read(id: number, picture: Uint8Array, language: string | undefined): Promise<string>;
  stop(id: number): void;
}
/** The part of a `Worker` the editor uses. */
export interface ReaderPort {
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}
export interface SystemReader {
  /** The languages it reads, each with its name, and the person's own; undefined when this computer has no text recognition. */
  about(): Promise<{ languages: [string, string][]; preferred: string } | undefined>;
  open(): ReaderPort;
}
type Page = { type?: unknown; id?: unknown; width?: unknown; height?: unknown; pixels?: unknown; language?: unknown };

/** How often the computer is asked what it reads before the panel does without. */
const ABOUT_TRIES = 6;

/** A page's pixels as a picture small enough to hand over. */
async function asPicture(width: number, height: number, pixels: Uint8Array): Promise<Uint8Array> {
  const c = new OffscreenCanvas(width, height);
  const g = c.getContext("2d");
  if (g === null) throw new Error("no canvas for the page");
  g.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength), width, height), 0, 0);
  return new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.95 })).arrayBuffer());
}

/** Names for the codes in the person's own words: the country only where a language comes more than once. */
export function named(codes: readonly string[], locale: string | undefined): [string, string][] {
  const base = (c: string) => c.split("-")[0]!;
  const names = new Intl.DisplayNames([locale ?? "en", "en"], { type: "language" });
  return codes.map((c): [string, string] => {
    const name = names.of(codes.filter((o) => base(o) === base(c)).length > 1 ? c : base(c)) ?? c;
    return [c, name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)];
  });
}

export function systemReader(host: HostReads, o: { locale?: string; picture?: typeof asPicture; againMs?: number } = {}): SystemReader {
  let ids = 0;
  return {
    async about() {
      // The editor asks once. A computer that is busy starting up may not answer the first time, so it is asked again for a while.
      let a: Reads | undefined;
      for (let left = ABOUT_TRIES; ; left--) {
        try {
          a = await host.about();
          break;
        } catch (e) {
          if (left <= 1) throw e;
          await new Promise((r) => setTimeout(r, o.againMs ?? 5_000));
        }
      }
      return a === undefined ? undefined : { languages: named(a.languages, o.locale), preferred: a.preferred };
    },
    open() {
      let reading: number | undefined;
      let over = false;
      const stop = () => {
        if (reading !== undefined) host.stop(reading);
        reading = undefined;
      };
      const port: ReaderPort = {
        onmessage: null,
        onerror: null,
        postMessage(message) {
          const m = (message ?? {}) as Page;
          if (m.type === "stop") return stop();
          if (m.type !== "page" || typeof m.id !== "number") return;
          const { id, width, height, pixels, language } = m;
          const mine = ++ids;
          reading = mine;
          void (async () => {
            let said: Record<string, unknown>;
            try {
              if (typeof width !== "number" || typeof height !== "number" || !(pixels instanceof Uint8Array) || pixels.byteLength !== width * height * 4) throw new Error("the pixels don't match the page");
              const picture = await (o.picture ?? asPicture)(width, height, pixels);
              if (reading !== mine) throw new Error("cancelled");
              said = { type: "lines", id, lines: await host.read(mine, picture, typeof language === "string" && language !== "" && language !== "auto" ? language : undefined) };
            } catch (e) {
              said = { type: "failed", id, error: e instanceof Error ? e.message : String(e) };
            }
            if (reading === mine) reading = undefined;
            if (!over) port.onmessage?.({ data: said });
          })();
        },
        terminate() {
          over = true;
          stop();
        },
      };
      return port;
    },
  };
}
