// Files in the Mac's top bar: a file that is pressed (in a reply, in the right strip, in the bot's folder) opens as a tab beside the chat's
// own, and fills the page while it is in front. The row is there only while a file is open. The files are the window's, whichever bot is.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { documentIcon } from "../../../../plugins/moss/plugins/shell/client/icons";
import { bridge } from "./bridge";
import { Face } from "./faces/Face";
import { FileView } from "./SideStrip";
import type { Attachment, BotHomeView, BotRow } from "../shared/view";

/** A file a bot sent (`file`), or one in its own folder (`path`). */
export type OpenFile = { key: string; bot: string; name: string } & ({ file: Attachment } | { path: string });
export const sentFile = (bot: string, file: Attachment): OpenFile => ({ key: `${bot}/${file.seq}/${file.n}/${file.name}`, bot, name: file.name, file });
export const homeFile = (bot: string, path: string): OpenFile => ({ key: `${bot}:${path}`, bot, name: path.split("/").at(-1) ?? path, path });

export interface Tabs { files: readonly OpenFile[]; front: OpenFile | undefined; open: (file: OpenFile) => void; show: (key: string | undefined) => void; close: (key: string) => void }
export function useFileTabs(): Tabs {
  const [{ files, at }, set] = useState<{ files: OpenFile[]; at?: string }>({ files: [] });
  const open = useCallback((file: OpenFile) => set((s) => ({ files: s.files.some((f) => f.key === file.key) ? s.files : [...s.files, file], at: file.key })), []);
  const show = useCallback((key: string | undefined) => set((s) => (s.at === key ? s : key === undefined ? { files: s.files } : { files: s.files, at: key })), []);
  // The one before a closed tab comes to the front, the chat before the first.
  const close = useCallback((key: string) => set((s) => {
    const i = s.files.findIndex((f) => f.key === key), left = s.files.filter((f) => f.key !== key), before = s.files[i - 1]?.key;
    return s.at !== key ? { ...s, files: left } : before === undefined ? { files: left } : { files: left, at: before };
  }), []);
  return { files, front: files.find((f) => f.key === at), open, show, close };
}

export function FileTabs({ tabs, bot, waits }: { tabs: Tabs; bot: BotRow | undefined; /** Something in the chat waits for the person while a file covers it. */ waits: boolean }) {
  const row = useRef<HTMLDivElement>(null), front = tabs.front?.key;
  useEffect(() => { row.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [front, tabs.files.length]);
  if (tabs.files.length === 0) return null;
  const tab = (key: string | undefined, name: string, mark: ReactNode): ReactNode => (
    <div key={key ?? ""} className="top-tab" data-front={key === front || undefined} title={name} onAuxClick={(e) => { if (e.button === 1 && key !== undefined) tabs.close(key); }}>
      <button type="button" role="tab" className="top-tab__show" aria-selected={key === front} onClick={() => tabs.show(key)}>{mark}<span className="top-tab__name">{name}</span></button>
      {key !== undefined ? <button type="button" className="top-tab__close" aria-label={`Close ${name}`} title="Close" onClick={() => tabs.close(key)}><MossIcon name="close" size={12} /></button> : null}
    </div>
  );
  return (
    <div className="top-tabs" role="tablist" aria-label="Open files" ref={row}>
      {tab(undefined, bot?.name ?? "Plugins", bot === undefined ? null : <span className="top-tab__face"><Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood="idle" size={22} surface="page" />{waits ? <i /> : null}</span>)}
      {tabs.files.map((f) => tab(f.key, f.name, documentIcon(f.name)))}
    </div>
  );
}

/** The file in front, as large as the page. */
export function FilePage({ open, corner, strip }: { open: OpenFile; /** The bell and the strip's button. */ corner?: ReactNode; /** The cards of other bots that wait. */ strip?: ReactNode }) {
  return (
    <main className="file-page" aria-label={open.name}>
      {corner !== undefined ? <div className="conversation__actions">{corner}</div> : null}
      {strip}
      {"file" in open ? <FileView bot={open.bot} file={open.file} /> : <HomeFile bot={open.bot} path={open.path} />}
    </main>
  );
}

function HomeFile({ bot, path }: { bot: string; path: string }) {
  const [view, setView] = useState<BotHomeView>();
  useEffect(() => {
    let live = true;
    setView(undefined);
    void bridge().botHome(bot, path).then((v) => { if (live) setView(v); }, () => { if (live) setView({ why: "The file can’t be read right now." }); });
    return () => { live = false; };
  }, [bot, path]);
  if (view === undefined) return null;
  return "text" in view ? <pre className="file-page__text">{view.text}</pre> : <p className="side__none">{"why" in view ? view.why : "This is a folder."}</p>;
}
