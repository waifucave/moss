// The device preview panel: a booted iOS Simulator's screen beside a code session, in a device frame. `PreviewPanel` fills the `panel` spot keyed
// `preview`, in coding sessions. It asks the host half for the tool's state and the simulators, accepts the `frames` stream the host half opens,
// and shows a plain state for each thing that can be missing: the tool, a running device, a stream this MOSS can't run yet, a run that ended.
import { MossIcon, usePluginApi, useT } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { AGENT_EVENT, DOWNLOAD, ENDED_EVENT, FRAMES_STREAM, type AgentEvent, type Device, type EndedEvent, type OpenAnswer, type StatusAnswer } from "../shared/protocol";
import { Screen } from "./screen";

export { screenDecoders } from "./screen";

export interface PreviewPanelProps { session?: string }

const MB = 1024 * 1024;
const megabytes = (n: number) => `${Math.max(1, Math.round(n / MB))} MB`;

type Note = { text: string; problem?: boolean };

export function PreviewPanel(_p: { props: PreviewPanelProps }) {
  const api = usePluginApi();
  const t = useT();
  const [status, setStatus] = useState<StatusAnswer | undefined>();
  const [udid, setUdid] = useState("");
  const [stream, setStream] = useState<{ gen: number; painted?: boolean; body: ReadableStream<Uint8Array> } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  /** A command the tool refused (text it can't type, a touch it rejected): said beside the live screen, which stays. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The characters the tool can't type, said beside the screen until the next typing that has none. */
  const [charNotice, setCharNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const gen = useRef(0);
  const shownUdid = useRef("");

  const [owner] = useState(() => crypto.randomUUID());
  const [liveInput, setLiveInput] = useState(false);
  /** What an agent does on the simulator that is shown: how it is turned, and its touch. */
  const [turn, setTurn] = useState<string | undefined>();
  const [touch, setTouch] = useState<AgentEvent["touch"]>();
  const [waiting, setWaiting] = useState(false);
  const [getting, setGetting] = useState(false);
  const [ended, setEnded] = useState(false);
  const attempted = useRef("");
  const latest = useRef(0);
  const mounted = useRef(false);

  const refresh = useCallback(async (preferred?: string) => {
    const request = ++latest.current;
    try {
      const s = await api.host.call<StatusAnswer>("status", { udid: preferred ?? shownUdid.current });
      if (request !== latest.current) return;
      setStatus(s);
      if (shownUdid.current && !s.devices.some((d) => d.udid === shownUdid.current && d.state === "Booted")) {
        const previous = shownUdid.current;
        shownUdid.current = "";
        attempted.current = "";
        setStream(null);
        setEnded(false);
        setNote(null);
        void api.host.call("close", { owner, udid: previous }).catch(() => undefined);
      }
      setUdid((now) => (s.devices.some((d) => d.udid === now) ? now : (s.devices.find((d) => d.state === "Booted") ?? s.devices[0])?.udid ?? ""));
    } catch (err) {
      if (request !== latest.current) return;
      setNote({ text: t("preview.failed", { message: err instanceof Error ? err.message : String(err) }), problem: true });
    }
  }, [api, t, owner]);

  useEffect(() => { void refresh(); }, [refresh]);

  // A download can outlive a panel or its RPC. Only watch while it is in flight.
  useEffect(() => {
    if (getting || status?.tool.kind !== "needs-tool" || status.tool.state !== "fetching") return;
    const timer = setTimeout(() => void refresh(), 750);
    return () => clearTimeout(timer);
  }, [status, refresh, getting]);

  useEffect(() => {
    if (!ended) return;
    const timer = setTimeout(() => {
      attempted.current = "";
      setEnded(false);
      void refresh();
    }, 2500);
    return () => clearTimeout(timer);
  }, [ended, refresh]);

  useEffect(() => {
    setWaiting(false);
    if (!stream) return;
    const timer = setTimeout(() => { if (!stream.painted) setWaiting(true); }, 10_000);
    return () => clearTimeout(timer);
  }, [stream]);

  // The screen's stream is accepted before the host half is asked to open it.
  useEffect(() => {
    mounted.current = true;
    const accepted = api.streams.accept(FRAMES_STREAM, (body) => {
      setEnded(false);
      setStream({ gen: ++gen.current, body });
      setNote(null);
    });
    const heard = api.host.on(ENDED_EVENT, (data) => {
      const e = data as Partial<EndedEvent>;
      if (e.udid !== shownUdid.current || (e.owner && e.owner !== owner)) return;
      setEnded(true);
      setStream(null);
      setNote({ text: typeof e.code === "number" ? t("preview.endedCode", { code: e.code }) : typeof e.signal === "string" ? t("preview.endedSignal", { signal: e.signal }) : typeof e.why === "string" ? t("preview.endedReason", { reason: e.why }) : t("preview.ended") });
    });
    const agent = api.host.on(AGENT_EVENT, (data) => {
      const e = data as AgentEvent;
      if (e.udid !== shownUdid.current) return;
      if (e.turn !== undefined) setTurn(e.turn);
      if (e.touch !== undefined) setTouch(e.touch);
    });
    return () => {
      mounted.current = false;
      ++latest.current;
      accepted();
      heard();
      agent();
      void api.host.call("close", { owner, udid: shownUdid.current }).catch(() => undefined);
    };
  }, [api, t, owner]);

  const call = useCallback(async (name: string, args: unknown) => {
    const r = (await api.host.call(name, args).catch((e) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))) as { ok?: boolean; message?: string; pending?: boolean };
    if (r?.ok === false && r.message) setNotice(t("preview.failed", { message: r.message }));
    else if (r?.ok === true) setNotice(null);
    return r;
  }, [api, t]);

  const show = async () => {
    attempted.current = udid;
    setEnded(false);
    setNote(null);
    setBusy(true);
    shownUdid.current = udid;
    try {
      const a = await api.host.call<OpenAnswer>("open", { udid, owner });
      if (a.kind === "streaming") {
        setLiveInput(a.liveInput === true);
        setTurn(a.turn);
        setTouch(undefined);
      }
      else if (a.kind === "cannot-stream") setNote({ text: t("preview.cantStream", { message: a.message }), problem: true });
      else if (a.kind === "failed") setNote({ text: t("preview.failed", { message: a.message }), problem: true });
      else if (a.kind === "needs-tool") { attempted.current = ""; await refresh(); }
    } catch (err) {
      setNote({ text: t("preview.failed", { message: err instanceof Error ? err.message : String(err) }), problem: true });
    }
    setBusy(false);
  };

  useEffect(() => {
    if (status?.devices.some((d) => d.udid === udid && d.state === "Booted") && !stream && !busy && !ended && attempted.current !== udid) void show();
  }, [status, udid, busy]);

  const boot = async () => {
    setNote({ text: t("preview.booting") });
    setBusy(true);
    let result = await call("boot", { udid, owner });
    const deadline = Date.now() + 6 * 60_000;
    // A cold runtime can suspend the whole machine long enough for the engine to
    // replace the host. A progress request only observes state, never replays boot.
    while (mounted.current && Date.now() < deadline) {
      if (!result?.pending) {
        if (!/took longer than|timed out|heartbeat|plugin crashed|restarting|isn't running here|host half isn't started/i.test(result?.message ?? "")) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (!mounted.current) return;
      }
      result = await call("boot", { udid, owner, poll: true });
    }
    if (result?.pending) result = { ok: false, message: t("preview.stillStarting") };
    if (!mounted.current) return;
    if (result?.ok === false) {
      setBusy(false);
      setNote({ text: result.message ?? t("preview.problem"), problem: true });
      return;
    }
    attempted.current = "";
    setBusy(false);
    setNote((n) => (n?.problem ? n : null));
    await refresh();
  };

  const selectDevice = async (next: string) => {
    setBusy(true);
    setEnded(false);
    attempted.current = "";
    const previous = shownUdid.current;
    shownUdid.current = "";
    setUdid(next);
    setStream(null);
    setNote(null);
    setNotice(null);
    setCharNotice(null);
    await Promise.all([refresh(next), api.host.call("close", { owner, udid: previous }).catch(() => undefined)]);
    setBusy(false);
  };

  const shutdown = async () => {
    setBusy(true);
    const result = await call("shutdown", { udid });
    setBusy(false);
    if (!result?.ok) {
      if (!stream && result.message) setNote({ text: result.message, problem: true });
      return;
    }
    setStream(null);
    setEnded(false);
    setNote(null);
    await refresh();
  };

  const getTool = async () => {
    if (status?.tool.kind !== "needs-tool") return;
    setGetting(true);
    setNote(null);
    try {
      // The SDK's component download waits through a layer timeout. A generic host
      // invocation can time out while the engine is still unpacking the archive.
      await api.downloads.fetch(DOWNLOAD);
      await refresh();
    } catch (err) {
      setStatus({ tool: { kind: "needs-tool", state: "failed", size: status.tool.size, error: err instanceof Error ? err.message : String(err) }, devices: [] });
    } finally { setGetting(false); }
  };

  if (status === undefined) {
    return <div className="pv"><div className="pv__note" data-preview="status" role="status" data-problem={note?.problem === true}>
      {note?.text ?? t("preview.loading")}
      {note?.problem && <button type="button" className="pv__button" onClick={() => { setNote(null); void refresh(); }}>{t("preview.retry")}</button>}
    </div></div>;
  }

  if (status.tool.kind === "mac-only") {
    return <div className="pv"><div className="pv__note" data-preview="status" role="status">{t("preview.macOnly")}</div></div>;
  }

  if (status.tool.kind === "needs-tool") {
    const tool = status.tool;
    return (
      <div className="pv">
        <div className="pv__note" data-preview="status" role="status">
          <p>{getting || tool.state === "fetching" ? t("preview.fetching") : t("preview.needsTool", { size: megabytes(tool.size) })}</p>
          {!getting && tool.state === "failed" && <p data-problem="true">{t("preview.getFailed", { error: tool.error ?? t("preview.retry") })}</p>}
          <button type="button" className="pv__button" disabled={getting || tool.state === "fetching"} onClick={() => void getTool()}>{tool.state === "failed" ? t("preview.retry") : t("preview.getTool")}</button>
        </div>
      </div>
    );
  }

  const device: Device | undefined = status.devices.find((d) => d.udid === udid);
  const on = device?.state === "Booted";
  return (
    <div className="pv">
      <div className="pv__bar">
        <label className="pv__label" htmlFor="pv-device">{t("preview.device")}</label>
        <select id="pv-device" className="pv__select" value={udid} disabled={busy} onChange={(e) => void selectDevice(e.target.value)}>
          {status.devices.map((d) => <option key={d.udid} value={d.udid}>{`${d.name} (${d.runtime})`}{d.state === "Booted" ? t("preview.running") : ""}</option>)}
        </select>
        {on && <button type="button" className="pv__button" disabled={busy} data-preview="shutdown" onClick={() => void shutdown()}><MossIcon name="power" size={16} />{t("preview.shutdown")}</button>}
        {on && (note?.problem || waiting) && <button type="button" className="pv__button" disabled={busy} onClick={() => void show()}><MossIcon name="preview" size={16} />{t("preview.show")}</button>}
        {device !== undefined && !on && <button type="button" className="pv__button" disabled={busy} data-preview="boot" onClick={() => void boot()}><MossIcon name="play" size={16} />{t("preview.boot")}</button>}
        <button type="button" className="pv__button" disabled={busy} onClick={() => void refresh(udid)}><MossIcon name="refresh" size={16} />{t("preview.refresh")}</button>
      </div>
      {stream !== null && note === null ? (
        <>
          <div className="pv__stage">
            <Screen turn={turn} touch={touch} device={device} liveInput={liveInput} key={stream.gen} stream={stream.body} udid={shownUdid.current} label={t("preview.screen")} call={call} onPicture={() => { stream.painted = true; setWaiting(false); }} onEnded={(reason) => { setEnded(true); setStream(null); setNote((n) => n ?? { text: reason !== undefined ? t("preview.endedReason", { reason }) : t("preview.ended") }); }} onNotice={(m) => setCharNotice(m === "" ? null : m)} cantType={(chars) => t("preview.cantType", { chars })} onProblem={(m) => setNote({ text: m === "no decoder" ? t("preview.noDecoder") : m === "garbled" ? t("preview.garbled") : t("preview.failed", { message: m }), problem: true })} />
          </div>
          {(notice ?? charNotice) !== null && <div className="pv__notice" data-preview="notice" role="alert">{notice ?? charNotice}</div>}
          {waiting && <div role="status" className="pv__notice">{t("preview.waiting")}</div>}
          <div className="pv__hint">{t("preview.hint")}</div>
        </>
      ) : (
        <div className="pv__note" data-preview="status" role="status" data-problem={note?.problem === true}>
          {note?.text ?? (status.devices.length === 0 ? (status.problem !== undefined ? t("preview.problem", { problem: status.problem }) : t("preview.noDevices")) : "")}
        </div>
      )}
    </div>
  );
}
