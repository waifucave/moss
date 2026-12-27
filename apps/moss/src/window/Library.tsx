import { windowText } from "./window-text";
// The Library: MOSS Code's own page (plugins/moss/plugins/panel/client/library), as wide as the window, with every file of the person's bots,
// sessions and agents and their own. Here only what it stands in: the engine's calls through main's one gate, the bots, and the ways out of it.
import { useEffect, useMemo, useState } from "react";
import { LibraryFiles, type LibraryHost } from "../../../../plugins/moss/plugins/panel/client/library/entry";
import { L } from "../../../../plugins/moss/plugins/panel/client/library/strings";
import { MarkdownText } from "../../../../plugins/moss/plugins/conversation/client/Markdown";
import { bridge } from "./bridge";
import { dragOf } from "./drags";
import type { Attachment, BotRow, FileLook } from "../shared/view";

/** Leave no page or stream behind, even if its address arrives after the person went back. */
export function useFileLook(load: (() => Promise<FileLook>) | undefined): FileLook | undefined {
  const [look, setLook] = useState<FileLook>();
  useEffect(() => {
    setLook(undefined);
    if (!load) return;
    let live = true, src: string | undefined;
    const close = () => { if (src !== undefined) bridge().pageClose?.(src); };
    void load().then((result) => {
      src = result.page ?? result.media?.url;
      if (live) setLook(result);
      else close();
    }, () => { if (live) setLook({}); });
    return () => { live = false; close(); };
  }, [load]);
  return look;
}

export function FileFrame({ name, src }: { name: string; src: string }) {
  return <iframe className="file-frame" aria-label={name} sandbox="allow-scripts" referrerPolicy="no-referrer" src={src} />;
}

function LibraryPage({ id, name }: { id: string; name: string }) {
  const load = useMemo(() => async () => {
    const page = await bridge().libraryPage?.(id);
    return page === undefined ? {} : { page };
  }, [id]);
  const look = useFileLook(load);
  if (!look) return <p className="cl-library__say" role="status">{L.loading}</p>;
  return look.page ? <FileFrame name={name} src={look.page} /> : <p className="cl-library__say" role="alert">{L.noPage}</p>;
}

/** What was drawn of a file already: asked for once while the window is open. */
const looks = new Map<string, Promise<{ picture?: string; text?: string }>>();
export function usePreview(file: Pick<Attachment, "library" | "preview">, want = true): { picture?: string; text?: string } | undefined {
  const [look, setLook] = useState<{ picture?: string; text?: string }>();
  const id = want && file.preview === undefined ? file.library : undefined;
  useEffect(() => {
    if (id === undefined || bridge().libraryPreview === undefined) return;
    let live = true;
    const got = looks.get(id) ?? bridge().libraryPreview!(id).catch(() => ({}));
    looks.set(id, got);
    if (looks.size > 300) looks.delete(looks.keys().next().value!);
    void got.then((l) => { if (live) setLook(l); });
    return () => { live = false; };
  }, [id]);
  return file.preview !== undefined ? { picture: file.preview } : look;
}

const WHOSE = ["all", "by.bots", "by.sessions", "by.person"] as const;
/** A document in Markdown is read as it looks, small on its card and whole beside the list. */
const VIEWERS: LibraryHost["viewers"] = [{ ref: "markdown", fields: { extensions: ["md", "markdown", "mdown"], text: true } }];
const openLink = (url: string): void => { if (/^https?:/i.test(url)) void bridge().openLink(url); };
/** The engine's calls the page makes, as `library.*` of main's gate (main/settings-calls.ts). */
const CORE: NonNullable<LibraryHost["core"]> = {
  call: async (method, params) => {
    const r = await (bridge().settingsCall?.(method, params ?? {}) ?? Promise.resolve({ ok: false as const, why: "" }));
    if (!r.ok) throw new Error(r.why ?? "");
    return r.value;
  },
};

export function Library({ bots, file, onBot }: { bots: readonly BotRow[]; /** The file to show at once, by its id in the list. */ file?: string; /** To a bot's conversation. */ onBot: (id: string) => void }) {
  const names = JSON.stringify(bots.map((b) => ({ id: b.id, name: b.name })));
  const host = useMemo((): LibraryHost => ({
    core: CORE, viewers: VIEWERS, editors: [], asData: true, whose: WHOSE, bots: JSON.parse(names) as { id: string; name: string }[],
    page: (item) => <LibraryPage key={`${item.id} ${item.at}`} id={item.id} name={item.name} />,
    get none() { return windowText("moss.bots.pages.libraryEmpty"); },
    part: (_name, _ref, given) => <div className="cl-conv-md library-page__read"><MarkdownText text={String(given.text ?? "")} onOpenLink={openLink} {...(given.small === true ? { bare: true } : {})} /></div>,
    onSession: async (id) => ((await bridge().openCodingSession?.(id).catch(() => false)) === true ? undefined : windowText("moss.bots.pages.codeFailed")),
    onBot,
    // (A session's own file is handed on as any other of the library: by its id, whichever bot stands with it.)
    drag: (item) => dragOf({ bot: item.bot?.id ?? (JSON.parse(names) as { id: string }[])[0]?.id ?? "", name: item.name, kind: item.kind === "picture" ? "image" : "file", library: item.id }),
  }), [names, onBot]);
  return <div className="library-page"><LibraryFiles host={host} {...(file === undefined ? {} : { params: { item: file } })} /></div>;
}
