import { kitText as viewText } from "@waifucave/moss-plugin-sdk/ui";
// The Mochi Maker panel: the editor in a frame of its own, on the person's files (`MossDesktop`), and the answers to the
// host half's tool requests for this panel's session. `MochiPanel` fills the `panel` spot keyed `mochi-maker`, in coding
// sessions (`when.session`).
import { openChannel, useHoldAwake, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { answerRequests } from "./answer";
import { AskCard, pressFor, type Asking } from "./ask";
import { CHANNEL_NAME, channelAdapter, type ChannelLike, type HostEvents } from "./channel";
import { bootEditor, domFrameHost, scriptInFrame, type BootedEditor, type EditorEntry } from "./editor-frame";
import { MossDesktop, type FilesLike } from "./editor-files";
import { NO_BUILD } from "../shared/protocol";
import type { PanelChannel } from "./channel";
import { canvasScaler } from "./images";
import { exporters, type EditorHandle } from "./run-glue";
import { runPanelTool, type MochiLike } from "./run-tool";
import { editorLook, mountControls, panelHost } from "./controls";
import { EditorLanguageNote } from "../../../vendor/craft/language";

export interface MochiPanelProps { session?: string }

/** How long the panel waits for the editor to put `window.mochi` up once its script is loaded. */
const BOOT_MS = 30_000;
/** Room in a reply for what is around the picture. */
const REPLY_OVERHEAD = 8 * 1024;

/** A line over the editor, for what the panel itself has to say. */
const NOTE: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "8px 12px", borderRadius: 10, background: "var(--moss-color-surface)", color: "var(--moss-color-text)", border: "1px solid var(--moss-color-hairline)" };

type Status = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

const newPeer = (): string => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function MochiPanel({ props }: { props: MochiPanelProps }) {
  const api = usePluginApi();
  const tokens = useTokens();
  const [page, setPage] = useState<Document>();
  useLayoutEffect(() => {
    if (page) editorLook(page, tokens);
  }, [page, tokens]);
  useLayoutEffect(() => {
    if (page) return mountControls(page);
  }, [page]);
  const holder = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<Status>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<Asking>();
  const [language, setLanguage] = useState<string>();
  const [notes, setNotes] = useState<readonly string[]>([]);
  // A tool running, or work not yet saved, keeps the panel from being put to sleep.
  useHoldAwake(busy || dirty);

  useEffect(() => {
    setPage(undefined);
    let booted: BootedEditor | undefined;
    let stopAnswering: (() => void) | undefined;
    let stopped = false;
    const peer = newPeer();
    let closeChannel: (() => Promise<void>) | undefined;
    let channel: PanelChannel | undefined;
    void (async () => {
      try {
        const files = api.files;
        if (files?.pickFolder === undefined || files.pickOpen === undefined) throw new Error("MOSS did not give this panel the files it needs.");
        const opened = await openChannel(api, CHANNEL_NAME, { peer, session: props.session ?? null });
        closeChannel = () => opened.close();
        const link = channelAdapter(opened as unknown as ChannelLike, api.host as unknown as HostEvents);
        channel = link;
        const desktop = new MossDesktop({ files: files as unknown as FilesLike, channel: link, onDirty: (s) => setDirty(s.dirty), onNote: (text) => setNotes((all) => (all.includes(text) ? all : [...all, text])), press: pressFor(setAsking) });
        const scaler = canvasScaler();
        await link.request("register", { peer, session: props.session });
        stopAnswering = answerRequests({
          channel: link, session: props.session, peer, busy: setBusy,
          run: async (req) => {
            const win = booted?.window as { mochi?: MochiLike; mochiEditor?: EditorHandle } | undefined;
            if (win?.mochi === undefined) return { ok: false, error: { message: "The editor is still loading; try again in a moment.", code: "loading" } };
            return runPanelTool(req, { mochi: win.mochi, scaler, imageBytes: Math.max(16 * 1024, link.limit - REPLY_OVERHEAD), ...exporters(desktop, () => win.mochiEditor) });
          },
        });
        // The host half reads the editor's page (its build comes with MOSS) and says where its files are and which to load.
        const entry = await link.request<EditorEntry>("editorEntry", undefined, { timeoutMs: 60_000 }).catch((err: unknown) => {
          throw err instanceof Error && err.message.startsWith(NO_BUILD) ? new Error(viewText("moss.kit.editor.missingEditor", { app: "Mochi Maker" })) : err;
        });
        if (stopped || holder.current === null) return;
        booted = await bootEditor(domFrameHost(), holder.current, desktop, entry, (path, frame) => scriptInFrame(`${entry.base.endsWith("/") ? entry.base : `${entry.base}/`}${path}`, frame), panelHost);
        if (stopped) { booted.stop(); return; }
        setLanguage((booted.window.mochiPanel as { language?: string } | undefined)?.language);
        setPage(holder.current?.querySelector("iframe")?.contentDocument ?? undefined);
        for (let waited = 0; booted.mochi() === undefined; waited += 100) {
          if (stopped) return;
          if (waited >= BOOT_MS) throw new Error(viewText("moss.kit.mochi.noStart"));
          await sleep(100);
        }
        setStatus({ state: "ready" });
      } catch (err) {
        if (!stopped) setStatus({ state: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      stopped = true;
      setAsking(undefined);
      stopAnswering?.();
      booted?.stop();
      void channel?.request("unregister", { peer }).catch(() => {}).then(() => closeChannel?.()).catch(() => {});
    };
    // The panel is for one session: a different session mounts another panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.session]);

  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <div ref={holder} style={{ position: "absolute", inset: 0 }} />
      <div style={{ position: "absolute", left: 12, right: 12, bottom: 12, display: "grid", gap: 8 }}>
        {notes.map((text) => (
          <div key={text} role="status" style={NOTE} data-mochi-note="">
            <span>{text}</span>
            <button type="button" onClick={() => setNotes((all) => all.filter((t) => t !== text))}>{viewText("moss.kit.editor.ok")}</button>
          </div>
        ))}
        <EditorLanguageNote started={language} style={NOTE} />
      </div>
      {asking !== undefined && <AskCard asking={asking} tokens={tokens} />}
      {status.state !== "ready" && (
        <div role="status" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 16, textAlign: "center" }}>
          {status.state === "loading" ? viewText("moss.kit.openMochi") : status.message}
        </div>
      )}
    </div>
  );
}
