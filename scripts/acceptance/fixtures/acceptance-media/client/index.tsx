// The acceptance run's media page: the user's click opens a file with the app's picker (a token, a name and a size back,
// never a path), the video plays from the media URL (range requests answered by the app), a WebAssembly module from this
// folder runs, a click saves a file with the save picker, and what a layer can do is read off. Everything it learned is a
// data attribute on its root, which the run reads. TSX importing React and the UI SDK, no react in the folder.
import { useEffect, useRef, useState } from "react";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";

type Facts = Record<string, string>;

export function AcceptanceMediaMain() {
  const api = usePluginApi();
  const [facts, setFacts] = useState<Facts>({});
  const video = useRef<HTMLVideoElement>(null);
  const set = (k: string, v: string) => setFacts((f) => ({ ...f, [k]: v }));
  const fail = (k: string) => (e: unknown) => set(k, `refused: ${String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160)}`);

  useEffect(() => {
    void (async () => {
      try {
        const mod = await WebAssembly.instantiateStreaming(fetch("/_p/acceptance-media/client/add.wasm"));
        set("wasm", `add(2,3)=${(mod.instance.exports as { add(a: number, b: number): number }).add(2, 3)}`);
      } catch (e) {
        set("wasm", `no: ${String(e)}`);
      }
      set("worker", await new Promise<string>((resolve) => {
        try {
          const w = new Worker(URL.createObjectURL(new Blob(["onmessage = (e) => postMessage(e.data * 2)"], { type: "text/javascript" })));
          w.onmessage = (e) => resolve(`x2=${e.data}`);
          w.onerror = () => resolve("no");
          w.postMessage(21);
          setTimeout(() => resolve("timeout"), 4000);
        } catch (e) {
          resolve(`no: ${String(e)}`);
        }
      }));
      set("webcodecs", typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === "undefined" ? "no" : "yes");
      set("webgl", document.createElement("canvas").getContext("webgl2") ? "webgl2" : "no");
      set("sab", `${typeof SharedArrayBuffer}/isolated=${String(self.crossOriginIsolated)}`);
    })();
  }, []);

  // A file dropped on the page: its name and token (never a path), or why not (`files.onDrop`).
  useEffect(() => {
    const stop = (api.files as unknown as { onDrop(l: (grants: { name: string; token: string }[], refused?: string) => void): () => void }).onDrop((grants, refused) => {
      set("drop", refused !== undefined ? `refused: ${refused}` : grants.map((g) => `${g.name} ${/^grant:[0-9a-f-]{36}$/.test(g.token) ? "token" : "bad-token"}`).join(","));
    });
    return stop;
  }, []);

  const folder = async () => {
    const r = (await (api.files as unknown as { pickFolder(o?: unknown): Promise<{ cancelled: true } | { grants: { name: string; access: string; token: string }[] }> }).pickFolder({}));
    if ("cancelled" in r) return set("folder", "cancelled");
    const g = r.grants[0]!;
    set("folder", `${g.name} ${g.access} ${/^grant:[0-9a-f-]{36}$/.test(g.token) ? "token" : "bad-token"}`);
  };
  const open = async () => {
    const r = await api.files.pickOpen({ filters: [{ name: "Video", extensions: ["webm", "mp4"] }] });
    if ("cancelled" in r) return set("open", "cancelled");
    const g = r.grants[0]!;
    set("open", `${g.name} ${g.size} ${g.access} ${/^grant:[0-9a-f-]{36}$/.test(g.token) ? "token" : "bad-token"}`);
    // Its host half uses the token as the path of `files.stat` (the core resolves it for this plugin alone): the size, or why not.
    void api.host.call<{ size?: number | null; file?: string; note?: string }>("statToken", { token: g.token }).then(
      (r) => set("host", r.note !== undefined ? `note: ${r.note}` : `size ${r.size} file ${r.file ?? "?"}`),
      (e: unknown) => set("host", `refused: ${String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160)}`),
    );
    const url = api.files.url(g.token);
    const part = await fetch(url, { headers: { Range: "bytes=0-9" } });
    set("range", `${part.status} ${part.headers.get("Content-Range")} ${(await part.arrayBuffer()).byteLength}`);
    set("past", String((await fetch(url, { headers: { Range: `bytes=${(g.size ?? 0) + 100}-` } })).status));
    const v = video.current!;
    v.onloadedmetadata = () => set("video", `${v.videoWidth}x${v.videoHeight} ${v.duration.toFixed(1)}s`);
    v.onerror = () => set("video", `error ${v.error?.code}`);
    v.src = url;
  };
  const save = async () => {
    const r = await api.files.pickSave({ suggestedName: "export.bin" });
    if ("cancelled" in r) return set("save", "cancelled");
    const g = r.grants[0]!;
    set("save", `${g.name} ${g.access} ${/^grant:/.test(g.token) ? "token" : "bad-token"}`);
  };
  const attrs = Object.fromEntries(Object.entries(facts).map(([k, v]) => [`data-${k}`, v]));
  return (
    <div data-acceptance-media="main" style={{ minHeight: 120 }} onDragOver={(e) => e.preventDefault()} {...attrs}>
      <button data-acceptance-media-step="open" onClick={() => void open().catch(fail("open"))}>Open video</button>
      <button data-acceptance-media-step="folder" onClick={() => void folder().catch(fail("folder"))}>Pick a folder</button>
      <button data-acceptance-media-step="save" onClick={() => void save().catch(fail("save"))}>Save a file</button>
      <video ref={video} muted width={64} height={48} />
    </div>
  );
}

/** The sidebar app entry's component (the sidebar draws its button from the entry's title and icon). */
export function AcceptanceMediaBadge() {
  return <span data-acceptance-media="badge">•</span>;
}

/** The panel beside a session: reads whether its frame is cross-origin isolated, then has a blob worker write a value into a
 *  SharedArrayBuffer with Atomics and wake the page, which reads it back without blocking. A failure is its reason, never a pass. */
export function AcceptanceMediaPanel() {
  const [facts, setFacts] = useState<Facts>({});
  const set = (k: string, v: string) => setFacts((f) => ({ ...f, [k]: v }));
  useEffect(() => {
    set("sab", `${typeof SharedArrayBuffer}/isolated=${String(self.crossOriginIsolated)}`);
    if (typeof SharedArrayBuffer === "undefined") return set("atomics", "no: SharedArrayBuffer is not defined");
    let worker: Worker | undefined;
    let url: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = (v: string) => {
      if (done) return;
      done = true;
      set("atomics", v);
    };
    try {
      const cells = new Int32Array(new SharedArrayBuffer(8));
      url = URL.createObjectURL(new Blob(["onmessage = (e) => { const c = new Int32Array(e.data); Atomics.store(c, 1, 42); Atomics.store(c, 0, 1); Atomics.notify(c, 0); }"], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onerror = (e) => finish(`no: worker error ${e.message}`);
      const waitAsync = (Atomics as unknown as { waitAsync?: (a: Int32Array, i: number, v: number, t?: number) => { async: boolean; value: unknown } }).waitAsync;
      const read = () => finish(Atomics.load(cells, 1) === 42 ? "atomics=42" : `no: read ${Atomics.load(cells, 1)}, flag ${Atomics.load(cells, 0)}`);
      const started = Date.now();
      const poll = () => {
        if (Atomics.load(cells, 0) === 1) return read();
        if (Date.now() - started > 5000) return finish("no: the worker's write did not arrive in 5 s");
        timer = setTimeout(poll, 25);
      };
      worker.postMessage(cells.buffer);
      if (typeof waitAsync === "function") {
        const r = waitAsync(cells, 0, 0, 5000);
        if (r.async) void (r.value as Promise<string>).then((how) => (how === "timed-out" ? finish("no: the worker's write did not arrive in 5 s") : read()));
        else read();
      } else poll();
    } catch (e) {
      finish(`no: ${String(e)}`);
    }
    return () => {
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      worker?.terminate();
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, []);
  const attrs = Object.fromEntries(Object.entries(facts).map(([k, v]) => [`data-${k}`, v]));
  return <div data-acceptance-media="panel" style={{ minHeight: 40 }} {...attrs}>Acceptance media panel</div>;
}
