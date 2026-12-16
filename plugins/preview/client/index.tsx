// The device preview panel: a booted iOS Simulator's screen beside a code session, in a device frame. `PreviewPanel` fills the `panel` spot keyed
// `preview`, in coding sessions. It asks the host half for the tool's state and the simulators, accepts the `frames` stream the host half opens,
// and shows a plain state for each thing that can be missing: the tool, a running device, a stream this MOSS can't run yet, a run that ended.
import { usePluginApi, useT } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ENDED_EVENT, FRAMES_STREAM, type Device, type EndedEvent, type OpenAnswer, type StatusAnswer } from "../shared/protocol";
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
  const [stream, setStream] = useState<{ gen: number; body: ReadableStream<Uint8Array> } | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  /** A command the tool refused (text it can't type, a touch it rejected): said beside the live screen, which stays. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The characters the tool can't type, said beside the screen until the next typing that has none. */
  const [charNotice, setCharNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const gen = useRef(0);
  const shownUdid = useRef("");

  const refresh = useCallback(async () => {
    try {
      const s = await api.host.call<StatusAnswer>("status");
      setStatus(s);
      setUdid((now) => (s.devices.some((d) => d.udid === now) ? now : (s.devices.find((d) => d.state === "Booted") ?? s.devices[0])?.udid ?? ""));
    } catch (err) {
      setNote({ text: t("preview.failed", { message: err instanceof Error ? err.message : String(err) }), problem: true });
    }
  }, [api, t]);

  useEffect(() => { void refresh(); }, [refresh]);

  // The screen's stream is accepted before the host half is asked to open it.
  useEffect(() => {
    const accepted = api.streams.accept(FRAMES_STREAM, (body) => {
      setStream({ gen: ++gen.current, body });
      setNote(null);
    });
    const heard = api.host.on(ENDED_EVENT, (data) => {
      const e = data as Partial<EndedEvent>;
      setStream(null);
      setNote({ text: typeof e.code === "number" ? t("preview.endedCode", { code: e.code }) : typeof e.signal === "string" ? t("preview.endedSignal", { signal: e.signal }) : typeof e.why === "string" ? t("preview.endedReason", { reason: e.why }) : t("preview.ended") });
    });
    return () => {
      accepted();
      heard();
      void api.host.call("close", { udid: shownUdid.current }).catch(() => undefined);
    };
  }, [api, t]);

  const call = useCallback(async (name: string, args: unknown) => {
    const r = (await api.host.call(name, args).catch((e) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))) as { ok?: boolean; message?: string };
    if (r?.ok === false && r.message) setNotice(t("preview.failed", { message: r.message }));
    else if (r?.ok === true) setNotice(null);
    return r;
  }, [api, t]);

  const show = async () => {
    setNote(null);
    setBusy(true);
    shownUdid.current = udid;
    try {
      const a = await api.host.call<OpenAnswer>("open", { udid });
      if (a.kind === "cannot-stream") setNote({ text: t("preview.cantStream", { message: a.message }), problem: true });
      else if (a.kind === "failed") setNote({ text: t("preview.failed", { message: a.message }), problem: true });
      else if (a.kind === "needs-tool") await refresh();
    } catch (err) {
      setNote({ text: t("preview.failed", { message: err instanceof Error ? err.message : String(err) }), problem: true });
    }
    setBusy(false);
  };

  const boot = async () => {
    setNote({ text: t("preview.booting") });
    setBusy(true);
    await call("boot", { udid });
    setBusy(false);
    setNote((n) => (n?.problem ? n : null));
    await refresh();
  };

  const getTool = async () => {
    setBusy(true);
    await api.host.call("fetchTool").catch(() => undefined);
    setBusy(false);
    await refresh();
  };

  if (status === undefined) {
    return <div className="pv"><div className="pv__note" data-preview="status" role="status" data-problem={note?.problem === true}>{note?.text ?? t("preview.loading")}</div></div>;
  }

  if (status.tool.kind === "mac-only") {
    return <div className="pv"><div className="pv__note" data-preview="status" role="status">{t("preview.macOnly")}</div></div>;
  }

  if (status.tool.kind === "needs-tool") {
    const tool = status.tool;
    return (
      <div className="pv">
        <div className="pv__note" data-preview="status" role="status">
          <p>{busy || tool.state === "fetching" ? t("preview.fetching") : t("preview.needsTool", { size: megabytes(tool.size) })}</p>
          {tool.state === "failed" && tool.error !== undefined && <p data-problem="true">{t("preview.getFailed", { error: tool.error })}</p>}
          <button type="button" className="pv__button" disabled={busy || tool.state === "fetching"} onClick={() => void getTool()}>{t("preview.getTool")}</button>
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
        <select id="pv-device" className="pv__select" value={udid} onChange={(e) => { setUdid(e.target.value); setStream(null); setNote(null); setNotice(null); setCharNotice(null); void api.host.call("close", { udid: shownUdid.current }).catch(() => undefined); }}>
          {status.devices.map((d) => <option key={d.udid} value={d.udid}>{`${d.name} (${d.runtime})`}</option>)}
        </select>
        {on && <button type="button" className="pv__button" disabled={busy} onClick={() => void show()}>{t("preview.show")}</button>}
        {device !== undefined && !on && <button type="button" className="pv__button" disabled={busy} onClick={() => void boot()}>{t("preview.boot")}</button>}
        <button type="button" className="pv__button" onClick={() => void refresh()}>{t("preview.refresh")}</button>
      </div>
      {stream !== null && note === null ? (
        <>
          <div className="pv__stage">
            <div className="pv__bezel" data-preview="bezel" data-device="phone">
              <Screen key={stream.gen} stream={stream.body} udid={shownUdid.current} label={t("preview.screen")} call={call} onEnded={(reason) => { setStream(null); setNote((n) => n ?? { text: reason !== undefined ? t("preview.endedReason", { reason }) : t("preview.ended") }); }} onNotice={(m) => setCharNotice(m === "" ? null : m)} cantType={(chars) => t("preview.cantType", { chars })} onProblem={(m) => setNote({ text: m === "no decoder" ? t("preview.noDecoder") : m === "garbled" ? t("preview.garbled") : t("preview.failed", { message: m }), problem: true })} />
            </div>
          </div>
          {(notice ?? charNotice) !== null && <div className="pv__notice" data-preview="notice" role="alert">{notice ?? charNotice}</div>}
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
